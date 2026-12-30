// utils/botfunds.js: DỰ ÁN DO BOT CHẠY. Không đụng Discord, chỉ đọc / ghi database.
//
// Giá cổ phần mỗi dự án chạy theo một bộ máy MÔ PHỎNG, mỗi giờ một bước (xem stepOf):
//   giá mới = giá cũ x (1 + lãi kỳ vọng nhỏ + dao động ngẫu nhiên), thỉnh thoảng có "tin tức" làm giá nhảy lên hoặc xuống.
// Bước của giờ h được sinh từ hạt giống cố định (tên dự án + số giờ), nên:
//   • kết quả KHÔNG phụ thuộc cửa hàng, doanh thu bán hàng hay tiền người chơi thua cờ bạc (không có dòng code nào đọc những thứ đó);
//   • bot tắt bao lâu cũng được: lần sau gọi sẽ tự tính bù đủ từng giờ, đúng như chạy liên tục;
//   • giá luôn tái tạo được, dễ kiểm thử.
//
// Tiền: người chơi mua / bán cổ phần trực tiếp với bot ở giá hiện tại (mua làm tròn lên, bán làm tròn xuống), phí 1,5% mỗi chiều bị đốt.
// Bot là bên đối ứng. Mỗi dự án có một "quỹ" `pool` (số nguyên CÓ DẤU) = tiền ròng bot đã nhận từ người chơi:
//   • giá tăng thì lúc bán bot phải trả nhiều hơn đã nhận, `pool` âm = bot đã tạo tiền để trả lãi;
//   • giá giảm thì bot nhận nhiều hơn trả lại, `pool` dương = tiền bị rút khỏi nền kinh tế.
// Bảng cân đối luôn khớp tuyệt đối:  tổng ví người chơi + tổng pool + tổng tiền phí đã đốt = không đổi.
// Lượng tiền bot có thể phải tạo thêm bị chặn bởi CAPACITY (tổng giá trị cổ phần tối đa mỗi dự án) và MAX_PER_USER.
const { raw, getUser, spend, addEira } = require('./db');
const D = require('../data/botfunds');
const M = require('../data/materials');

const HOUR = 3600_000;
const DAY = 24 * HOUR;

raw.exec(`
CREATE TABLE IF NOT EXISTS bot_funds (
    key       TEXT PRIMARY KEY,
    nav       REAL NOT NULL,
    last_hour INTEGER NOT NULL,
    units     INTEGER NOT NULL DEFAULT 0,
    pool      INTEGER NOT NULL DEFAULT 0,
    burned    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_fund_holdings (
    user_id  TEXT NOT NULL,
    fund_key TEXT NOT NULL,
    shares   INTEGER NOT NULL DEFAULT 0,
    cost     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, fund_key)
);
CREATE TABLE IF NOT EXISTS bot_fund_snaps (
    fund_key TEXT NOT NULL,
    at       INTEGER NOT NULL,
    nav      REAL NOT NULL,
    PRIMARY KEY (fund_key, at)
);
CREATE TABLE IF NOT EXISTS bot_fund_events (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    fund_key TEXT NOT NULL,
    at       INTEGER NOT NULL,
    pct      REAL NOT NULL,
    text     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_fund_events ON bot_fund_events (fund_key, at);
`);

function withTx(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
}

// ---------- bộ máy giá ----------
// Khóa bí mật trộn vào hạt giống để người có mã nguồn không tính trước được giá.
// Ưu tiên biến FUND_SEED; không đặt thì tạo ngẫu nhiên một lần và lưu trong database.
raw.exec('CREATE TABLE IF NOT EXISTS bot_fund_secret (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)');
raw.prepare('INSERT OR IGNORE INTO bot_fund_secret (id, value) VALUES (1, ?)').run(require('node:crypto').randomBytes(32).toString('hex'));
const SECRET = process.env.FUND_SEED || raw.prepare('SELECT value FROM bot_fund_secret WHERE id = 1').get().value;

function seedOf(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
}
function mulberry32(a) {
    return function next() {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Một bước của giờ `hour`: trả về { r: mức thay đổi của giá, event: tin tức (hoặc null) }. Thuần túy, chỉ phụ thuộc (dự án, giờ).
function stepOf(def, hour) {
    const rng = mulberry32(require('node:crypto').createHmac('sha256', SECRET).update(`${def.key}:${hour}`).digest().readUInt32LE(0));
    const u1 = Math.max(rng(), 1e-12), u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const muH = def.mu / 100 / 24;
    const sigH = def.sigma / 100 / Math.sqrt(24);
    let r = muH + sigH * z;
    let event = null;
    if (rng() < def.pJump) {
        const up = rng() < 0.5;
        const mag = (1.5 + rng() * 1.5) * (def.sigma / 100);   // tin tức làm giá nhảy 1,5 đến 3 lần biến động mỗi ngày, lên hoặc xuống ngang nhau
        r += up ? mag : -mag;
        const pool = up ? def.good : def.bad;
        event = { up, pct: up ? mag : -mag, text: pool[Math.floor(rng() * pool.length) % pool.length] };
    }
    return { r: Math.max(-0.25, Math.min(0.25, r)), event };
}

// Mô phỏng thuần túy (không ghi database): dùng cho kiểm thử cân bằng
function simulate(def, fromHour, hours, nav0 = D.START_NAV) {
    let nav = nav0;
    const path = [nav];
    for (let h = fromHour + 1; h <= fromHour + hours; h++) { nav = Math.max(D.MIN_NAV, nav * (1 + stepOf(def, h).r)); path.push(nav); }
    return path;
}

// Tua dự án đến thời điểm now (tính bù từng giờ). Phải gọi trong giao dịch.
function advanceFund(def, now) {
    const row = raw.prepare('SELECT * FROM bot_funds WHERE key = ?').get(def.key);
    const hNow = Math.floor(now / HOUR);
    if (hNow <= row.last_hour) return row;
    let nav = row.nav;
    const keepFrom = hNow - D.BACKFILL_HOURS;
    const insS = raw.prepare('INSERT OR REPLACE INTO bot_fund_snaps (fund_key, at, nav) VALUES (?, ?, ?)');
    const insE = raw.prepare('INSERT INTO bot_fund_events (fund_key, at, pct, text) VALUES (?, ?, ?, ?)');
    for (let h = row.last_hour + 1; h <= hNow; h++) {
        const { r, event } = stepOf(def, h);
        nav = Math.max(D.MIN_NAV, nav * (1 + r));
        if (h > keepFrom) {
            insS.run(def.key, h * HOUR, nav);
            if (event) insE.run(def.key, h * HOUR, event.pct, event.text);
        }
    }
    const cutoff = (hNow - D.BACKFILL_HOURS) * HOUR;
    raw.prepare('DELETE FROM bot_fund_snaps WHERE fund_key = ? AND at <= ?').run(def.key, cutoff);
    raw.prepare('DELETE FROM bot_fund_events WHERE fund_key = ? AND at <= ?').run(def.key, cutoff);
    raw.prepare('UPDATE bot_funds SET nav = ?, last_hour = ? WHERE key = ?').run(nav, hNow, def.key);
    return { ...row, nav, last_hour: hNow };
}

// Lần đầu chạy: tạo dự án và mô phỏng sẵn 5 ngày để biểu đồ không trống (kết quả giống hệt nếu đã chạy liên tục từ 5 ngày trước)
function seedFunds(now = Date.now()) {
    withTx(() => {
        for (const def of D.FUNDS) {
            if (raw.prepare('SELECT 1 FROM bot_funds WHERE key = ?').get(def.key)) continue;
            raw.prepare('INSERT INTO bot_funds (key, nav, last_hour) VALUES (?, ?, ?)').run(def.key, D.START_NAV, Math.floor(now / HOUR) - D.BACKFILL_HOURS);
        }
        for (const def of D.FUNDS) advanceFund(def, now);
    });
}
seedFunds();

// ---------- đọc dữ liệu ----------
const sellPrice = (nav) => Math.max(1, Math.floor(nav));
const buyPrice = (nav) => Math.max(1, Math.ceil(nav));
const holdingOf = (uid, key) => raw.prepare('SELECT shares, cost FROM bot_fund_holdings WHERE user_id = ? AND fund_key = ?').get(uid, key) || { shares: 0, cost: 0 };

function snapAtOrBefore(key, at) {
    return raw.prepare('SELECT nav FROM bot_fund_snaps WHERE fund_key = ? AND at <= ? ORDER BY at DESC LIMIT 1').get(key, at)
        || raw.prepare('SELECT nav FROM bot_fund_snaps WHERE fund_key = ? ORDER BY at ASC LIMIT 1').get(key);
}

function describeFund(def, row, uid, now) {
    const nav = row.nav;
    const ref24 = snapAtOrBefore(def.key, now - DAY)?.nav ?? nav;
    const ref5 = raw.prepare('SELECT nav FROM bot_fund_snaps WHERE fund_key = ? ORDER BY at ASC LIMIT 1').get(def.key)?.nav ?? nav;
    const ev = raw.prepare('SELECT at, pct, text FROM bot_fund_events WHERE fund_key = ? ORDER BY at DESC LIMIT 1').get(def.key);
    const h = holdingOf(uid, def.key);
    const value = h.shares * sellPrice(nav);
    return {
        def, nav, price: sellPrice(nav), buyPrice: buyPrice(nav),
        change24: nav / ref24 - 1, change5: nav / ref5 - 1,
        news: ev ? { at: ev.at, pct: ev.pct, up: ev.pct > 0, text: ev.text } : null,
        holding: { shares: h.shares, cost: h.cost, value, pl: h.cost ? value / h.cost - 1 : 0, plAmount: value - h.cost },
        roomValue: Math.max(0, D.CAPACITY - row.units * buyPrice(nav)),
        maxHoldShares: Math.max(0, Math.floor(D.MAX_PER_USER / buyPrice(nav)) - h.shares),
    };
}

function listFunds(uid, now = Date.now()) {
    return withTx(() => D.FUNDS.map((def) => describeFund(def, advanceFund(def, now), uid, now)));
}

function getFund(key, uid, now = Date.now()) {
    const def = D.byKey.get(key);
    if (!def) return null;
    return withTx(() => describeFund(def, advanceFund(def, now), uid, now));
}

// Dữ liệu cho ảnh biểu đồ (utils/chart.js, chế độ dự án bot)
function chartData(key, uid, now = Date.now()) {
    const def = D.byKey.get(key);
    if (!def) return null;
    return withTx(() => {
        const row = advanceFund(def, now);
        const info = describeFund(def, row, uid, now);
        const since = now - D.HISTORY_DAYS * DAY;
        return {
            fund: def, info, now, since, price: info.price,
            ref: snapAtOrBefore(key, now - DAY)?.nav ?? row.nav,
            snaps: raw.prepare('SELECT at, nav FROM bot_fund_snaps WHERE fund_key = ? AND at >= ? ORDER BY at').all(key, since),
            events: raw.prepare('SELECT at, pct, text FROM bot_fund_events WHERE fund_key = ? AND at >= ? ORDER BY at').all(key, since)
                .map((e) => ({ at: e.at, pct: e.pct, up: e.pct > 0, text: e.text })),
        };
    });
}

// ---------- mua / bán ----------
const feeOf = (amount, pct) => Math.max(1, Math.floor((amount * pct) / 100));

function buyShares(uid, key, n, now = Date.now()) {
    return withTx(() => {
        const def = D.byKey.get(key);
        if (!def) return { ok: false, reason: 'fund' };
        if (!Number.isInteger(n) || n < 1) return { ok: false, reason: 'qty' };
        const row = advanceFund(def, now);
        const price = buyPrice(row.nav);
        const h = holdingOf(uid, key);
        const maxMore = Math.max(0, Math.floor(D.MAX_PER_USER / price) - h.shares);
        if (n > maxMore) return { ok: false, reason: 'cap', max: maxMore, limit: D.MAX_PER_USER };
        if ((row.units + n) * price > D.CAPACITY) return { ok: false, reason: 'capacity', room: Math.max(0, Math.floor(D.CAPACITY / price) - row.units) };
        const cost = n * price;
        const fee = feeOf(cost, D.BUY_FEE_PCT);
        getUser(uid);
        if (!spend(uid, cost + fee)) return { ok: false, reason: 'money', cost: cost + fee };
        raw.prepare(`INSERT INTO bot_fund_holdings (user_id, fund_key, shares, cost) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, fund_key) DO UPDATE SET shares = shares + excluded.shares, cost = cost + excluded.cost`).run(uid, key, n, cost);
        raw.prepare('UPDATE bot_funds SET units = units + ?, pool = pool + ?, burned = burned + ? WHERE key = ?').run(n, cost, fee, key);
        return { ok: true, def, n, price, cost, fee, total: cost + fee, held: h.shares + n };
    });
}

// n = null: bán hết
function sellShares(uid, key, n = null, now = Date.now()) {
    return withTx(() => {
        const def = D.byKey.get(key);
        if (!def) return { ok: false, reason: 'fund' };
        const row = advanceFund(def, now);
        const h = holdingOf(uid, key);
        if (h.shares < 1) return { ok: false, reason: 'noshares' };
        const qty = n == null ? h.shares : n;
        if (!Number.isInteger(qty) || qty < 1) return { ok: false, reason: 'qty' };
        if (qty > h.shares) return { ok: false, reason: 'toomany', held: h.shares };
        const price = sellPrice(row.nav);
        const gross = qty * price;
        const fee = feeOf(gross, D.SELL_FEE_PCT);
        const costPart = qty === h.shares ? h.cost : Math.round((h.cost * qty) / h.shares);
        addEira(uid, gross - fee);
        if (qty === h.shares) raw.prepare('DELETE FROM bot_fund_holdings WHERE user_id = ? AND fund_key = ?').run(uid, key);
        else raw.prepare('UPDATE bot_fund_holdings SET shares = shares - ?, cost = cost - ? WHERE user_id = ? AND fund_key = ?').run(qty, costPart, uid, key);
        raw.prepare('UPDATE bot_funds SET units = units - ?, pool = pool - ?, burned = burned + ? WHERE key = ?').run(qty, gross, fee, key);
        return { ok: true, def, n: qty, price, gross, fee, net: gross - fee, cost: costPart, pl: gross - fee - costPart, left: h.shares - qty };
    });
}

const findFund = (text) => D.findFund(text, M.norm);

module.exports = {
    HOUR, DAY, listFunds, getFund, chartData, buyShares, sellShares, findFund, stepOf, simulate, seedFunds,
    sellPrice, buyPrice,
};