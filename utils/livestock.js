// utils/livestock.js: CHUỒNG TRẠI. Không đụng Discord, chỉ đọc / ghi database.
//
// Thời gian chạy "lười": mỗi con vật chỉ lưu MỐC giờ (ready_at / sell_at), trạng thái được suy ra từ giờ hiện tại khi cần,
// nên không cần bộ quét định kỳ và bot tắt bao lâu cũng không lệch. Mọi hàm ghi chạy đồng bộ trong MỘT giao dịch.
//
// Tiền: mua con vật và mở ô là ĐỐT tiền (trừ ví); thu hoạch và bán là nhận tiền từ hệ thống (như khu vườn).
const { raw, getUser, spend, addEira } = require('./db');
const A = require('../data/animals');
const M = require('../data/materials');

raw.exec(`
CREATE TABLE IF NOT EXISTS pens (
    user_id  TEXT PRIMARY KEY,
    capacity INTEGER NOT NULL DEFAULT ${A.START_SLOTS}
);
CREATE TABLE IF NOT EXISTS animals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    species    TEXT NOT NULL,
    bought_at  INTEGER NOT NULL,
    rounds_done INTEGER NOT NULL DEFAULT 0,
    ready_at   INTEGER NOT NULL DEFAULT 0,
    sell_at    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_animals_user ON animals (user_id);
`);

function withTx(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
}

function getPen(userId) {
    raw.prepare('INSERT OR IGNORE INTO pens (user_id, capacity) VALUES (?, ?)').run(userId, A.START_SLOTS);
    return raw.prepare('SELECT capacity FROM pens WHERE user_id = ?').get(userId);
}
const animalRows = (userId) => raw.prepare('SELECT * FROM animals WHERE user_id = ? ORDER BY id').all(userId).filter((a) => A.byKey.has(a.species));

// producing: đang chờ lứa sản phẩm kế tiếp | ready: có sản phẩm để thu | finishing: đã thu đủ lứa, chờ đủ lớn | sellable: bán được
function stateOf(a, sp, now) {
    if (sp.produce && a.rounds_done < sp.produce.rounds) return now >= a.ready_at ? 'ready' : 'producing';
    return now >= a.sell_at ? 'sellable' : 'finishing';
}

const expandCost = (capacity) => (capacity < A.MAX_SLOTS ? A.SLOT_PRICE[capacity - A.START_SLOTS] : null);

// Toàn cảnh chuồng của một người ở thời điểm now
function penView(userId, now = Date.now()) {
    const { capacity } = getPen(userId);
    const animals = animalRows(userId).map((a) => {
        const sp = A.byKey.get(a.species);
        return { id: a.id, sp, state: stateOf(a, sp, now), roundsDone: a.rounds_done, rounds: sp.produce ? sp.produce.rounds : 0, readyAt: a.ready_at, sellAt: a.sell_at };
    });
    const ready = animals.filter((x) => x.state === 'ready');
    const sellable = animals.filter((x) => x.state === 'sellable');
    return {
        capacity, animals, free: Math.max(0, capacity - animals.length), expandCost: expandCost(capacity),
        ready: ready.length, sellable: sellable.length,
        readyValue: ready.reduce((s, x) => s + x.sp.produce.value, 0),
        sellValue: sellable.reduce((s, x) => s + x.sp.meat, 0),
    };
}

// Mua qty con cùng một loài. Chuồng phải còn đủ ô trống.
function buyAnimals(userId, key, qty, now = Date.now()) {
    return withTx(() => {
        const sp = A.byKey.get(key);
        if (!sp) return { ok: false, reason: 'species' };
        if (!Number.isInteger(qty) || qty < 1) return { ok: false, reason: 'qty' };
        const { capacity } = getPen(userId);
        const have = animalRows(userId).length;
        const free = capacity - have;
        if (qty > free) return { ok: false, reason: 'full', free: Math.max(0, free), capacity };
        const cost = sp.price * qty;
        getUser(userId);
        if (!spend(userId, cost)) return { ok: false, reason: 'money', cost };
        const ins = raw.prepare('INSERT INTO animals (user_id, species, bought_at, rounds_done, ready_at, sell_at) VALUES (?, ?, ?, 0, ?, ?)');
        for (let i = 0; i < qty; i++) ins.run(userId, key, now, sp.produce ? now + sp.produce.intervalMs : 0, sp.produce ? 0 : now + sp.finishMs);
        return { ok: true, sp, qty, cost, free: free - qty };
    });
}

// Mở thêm một ô chuồng (ô 4, 5, 6)
function expandPen(userId) {
    return withTx(() => {
        const { capacity } = getPen(userId);
        const cost = expandCost(capacity);
        if (cost == null) return { ok: false, reason: 'max', capacity };
        getUser(userId);
        if (!spend(userId, cost)) return { ok: false, reason: 'money', cost };
        raw.prepare('UPDATE pens SET capacity = capacity + 1 WHERE user_id = ?').run(userId);
        return { ok: true, capacity: capacity + 1, cost, next: expandCost(capacity + 1) };
    });
}

// Mốc gần nhất có việc để làm (lứa sản phẩm kế tiếp hoặc lúc bán được), 0 nếu không có con nào đang chờ
function nextEventAt(userId, now) {
    let best = 0;
    for (const a of animalRows(userId)) {
        const sp = A.byKey.get(a.species);
        const st = stateOf(a, sp, now);
        const at = st === 'producing' ? a.ready_at : st === 'finishing' ? a.sell_at : 0;
        if (at && (!best || at < best)) best = at;
    }
    return best;
}

// Thu mọi sản phẩm đã sẵn sàng (sữa / trứng / len). Mỗi con thu được một lứa; lứa kế tiếp tính từ lúc thu.
function collect(userId, now = Date.now()) {
    return withTx(() => {
        const lines = new Map();
        let total = 0, count = 0;
        for (const a of animalRows(userId)) {
            const sp = A.byKey.get(a.species);
            if (stateOf(a, sp, now) !== 'ready') continue;
            const done = a.rounds_done + 1;
            if (done < sp.produce.rounds) raw.prepare('UPDATE animals SET rounds_done = ?, ready_at = ? WHERE id = ?').run(done, now + sp.produce.intervalMs, a.id);
            else raw.prepare('UPDATE animals SET rounds_done = ?, ready_at = 0, sell_at = ? WHERE id = ?').run(done, now + sp.finishMs, a.id);
            const l = lines.get(sp.key) || { sp, count: 0, value: 0 };
            l.count++; l.value += sp.produce.value;
            lines.set(sp.key, l);
            total += sp.produce.value; count++;
        }
        if (!count) return { ok: false, reason: 'none', nextAt: nextEventAt(userId, now) };
        addEira(userId, total);
        return { ok: true, total, count, lines: [...lines.values()], nextAt: nextEventAt(userId, now) };
    });
}

// Bán thịt mọi con đã đủ lớn. Con vật biến mất, ô chuồng trống ra.
function sell(userId, now = Date.now()) {
    return withTx(() => {
        const lines = new Map();
        let total = 0, count = 0;
        for (const a of animalRows(userId)) {
            const sp = A.byKey.get(a.species);
            if (stateOf(a, sp, now) !== 'sellable') continue;
            raw.prepare('DELETE FROM animals WHERE id = ?').run(a.id);
            const l = lines.get(sp.key) || { sp, count: 0, value: 0 };
            l.count++; l.value += sp.meat;
            lines.set(sp.key, l);
            total += sp.meat; count++;
        }
        if (!count) return { ok: false, reason: 'none', nextAt: nextEventAt(userId, now) };
        addEira(userId, total);
        return { ok: true, total, count, lines: [...lines.values()] };
    });
}

const findSpecies = (text) => A.findSpecies(text, M.norm);

module.exports = { penView, buyAnimals, expandPen, collect, sell, findSpecies, stateOf, expandCost, nextEventAt };