// utils/startup.js: KHỞI NGHIỆP (gọi vốn dự án). Không đụng Discord, chỉ đọc / ghi database.
//
// Vòng đời một dự án:  funding (gọi vốn) -> active (hoạt động) -> frozen (đóng băng nếu lỗ nặng) -> closed | bankrupt
//                      funding có thể kết thúc bằng failed (không đủ vốn, hoàn tiền) hoặc cancelled (chủ hủy, hoàn tiền).
//
// Loại dự án (giai đoạn 1): XƯỞNG vật liệu. Xưởng sản xuất nguyên liệu bậc 1 của MỘT nhóm (dây / lưỡi / thân / phụ kiện)
// rồi bán cho người chơi RẺ HƠN giá cửa hàng của bot (eshopcan / emua). Chi phí sản xuất và phí vận hành bị ĐỐT (rút khỏi nền kinh tế).
//
// Nguyên tắc tiền (rất quan trọng, đã kiểm thử bằng bảng cân đối):
//   Tổng (ví người chơi + kho dự án + tiền đã đốt) không đổi. Không có chỗ nào tự sinh ra Eira.
//   - Tiền góp vốn nằm trong KHO DỰ ÁN (vault), không bao giờ chảy vào ví người tạo. Chủ không rút vốn ra được.
//   - Gọi vốn: kho = tiền đang giữ (escrow). Không đủ vốn khi hết hạn thì hoàn lại toàn bộ (trừ phí niêm yết đã đốt).
//   - Trách nhiệm hữu hạn: nhà đầu tư chỉ mất tối đa số đã góp, không bao giờ bị trừ thêm.
//   - Khi kết thúc / phá sản mà kho dưới vốn gốc: nhà đầu tư được trả TRƯỚC, phần lỗ đầu tiên do vốn của chủ gánh (first loss).
//
// Thời gian chạy "lười" (lazy): mỗi lần có người xem / mua / góp vốn, dự án được tua đến thời điểm hiện tại theo từng giờ.
// Thêm bộ quét định kỳ (startSweeper) để dự án không có ai chạm vào vẫn được chia lãi, đóng băng, phá sản đúng hạn,
// kể cả khi bot tắt một lúc rồi bật lại (nó tự bắt kịp theo từng giờ, kết quả giống hệt chạy liên tục).
// Mọi hàm công khai chạy đồng bộ trong MỘT giao dịch: lỗi giữa chừng thì không ghi gì.
const { randomInt } = require('node:crypto');
const { raw, getUser, spend, addEira } = require('./db');
const M = require('../data/materials');
const BF = require('../data/botfunds');
const { num } = require('./format');

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ===== ĐỘI THƯƠNG THUYỀN: không bán hàng cho người chơi, lời lỗ do mỗi chuyến đi quay ngẫu nhiên =====
// Khác xưởng: tiền THẮNG là Eira mới được tạo ra (ghi âm vào `burned` để bảng cân đối vẫn khớp), tiền THUA bị đốt.
// Mỗi chuyến tính theo phần trăm VỐN GỐC (goal). win / lose tính bằng phần vạn: 40 = 0,4%.
const SHIP = {
    MAX_GOAL: 5_000_000,          // trần vốn một đội, giới hạn lượng Eira tạo ra
    VOYAGE_MS: 4 * 3600_000,      // 4 giờ một chuyến (6 chuyến / ngày)
    ROUTES: {
        venbo:     { title: 'Ven bờ (an toàn)',  winPct: 80, win: 40,  lose: 125 },   // trung bình ~ +0,4%/ngày
        liendao:   { title: 'Liên đảo (vừa)',    winPct: 65, win: 100, lose: 165 },   // ~ +0,4%/ngày
        vienduong: { title: 'Viễn dương (liều)', winPct: 45, win: 250, lose: 190 },   // ~ +0,5%/ngày
    },
};
const isShip = (s) => Object.hasOwn(SHIP.ROUTES, s.fam);

// ===== Cấu hình: chỉnh ở đây để cân bằng =====
const cfg = {
    SHARES: 1000,                 // mỗi dự án có đúng 1000 cổ phần. Giá 1 cổ phần = vốn / 1000 (nên vốn phải là bội của GOAL_STEP)
    MIN_GOAL: 100_000,            // vốn gọi tối thiểu
    MAX_GOAL: 20_000_000,         // vốn gọi tối đa
    GOAL_STEP: 1000,
    FUND_MS: 48 * HOUR,           // thời gian mở gọi vốn
    LIFE_MS: 0,                   // vòng đời sau khi chạy (vd 21 * DAY), hết hạn thì tất toán. 0 = không giới hạn
    MIN_ROD_LEVEL: 10,            // cấp cần câu tối thiểu để lập dự án (chặn tài khoản phụ mới tạo)
    LIST_FEE_PCT: 0.01,           // phí niêm yết (bị đốt) = 1% vốn, tối thiểu LIST_FEE_MIN
    LIST_FEE_MIN: 1000,
    OWNER_MIN_PCT: 25,            // chủ phải giữ ít nhất 25% cổ phần (khóa suốt vòng đời)
    OWNER_MAX_PCT: 100,           // tối đa 100%: chủ tự góp toàn bộ thì chạy ngay, không cần gọi vốn
    INVESTOR_MAX_PCT: 30,         // mỗi nhà đầu tư tối đa 30% một dự án

    // --- Phát hành thêm cổ phần, đóng dự án ---
    ISSUE_MIN_AGE_MS: 7 * DAY,    // dự án chạy ít nhất 7 ngày mới được phát hành thêm
    ISSUE_GAP_MS: 7 * DAY,        // hai đợt phát hành cách nhau ít nhất 7 ngày
    ISSUE_MAX_PCT: 20,            // mỗi đợt tối đa 20% số cổ phần đang có
    ISSUE_PRIORITY_MS: 24 * HOUR, // cổ đông cũ được mua trước, theo tỷ lệ đang giữ
    ISSUE_PUBLIC_MS: 48 * HOUR,   // sau đó mở cho mọi người
    CLOSE_MIN_AGE_MS: 7 * DAY,    // dự án chạy ít nhất 7 ngày chủ mới được đóng
    NAME_MIN: 3, NAME_MAX: 24,

    // --- Xưởng ---
    PRICE_MIN_PCT: 80,            // giá bán thấp nhất = 80% giá cửa hàng của bot
    PRICE_MAX_PCT: 95,            // cao nhất 95% (luôn rẻ hơn bot)
    DEFAULT_PRICE_PCT: 85,
    UNIT_COST: 150,               // chi phí sản xuất 1 món bậc 1 (bị đốt)
    CAP_DIV: 100_000,             // sản lượng tối đa mỗi giờ = vốn / CAP_DIV (vốn 1 triệu -> 10 món / giờ)
    STOCK_HOURS: 24,              // kho chứa tối đa bằng sản lượng 24 giờ
    DECAY: 0.03,                  // mỗi giờ hàng tồn hao hụt 3% (làm cho hàng ế gây lỗ)
    UPKEEP_RATE: 0.004,           // phí vận hành mỗi ngày = 0,4% vốn (bị đốt)
    STOP_PRODUCE_MS: 24 * HOUR,   // 24 giờ cuối vòng đời không sản xuất thêm (để bán nốt hàng tồn)
    MAX_BUY: 500,                 // mỗi lần mua tối đa 500 món

    // --- Chia lãi, lỗ ---
    PAYOUT_MS: 24 * HOUR,         // chia lãi mỗi 24 giờ
    TAX: 0.10,                    // thuế 10% trên cổ tức (bị đốt)
    MIN_CASH_PCT: 20,             // luôn giữ lại tiền mặt = 20% vốn khi chia lãi
    FREEZE_RATIO: 0.5,            // giá trị sổ sách dưới 50% vốn gốc thì đóng băng
    RESUME_RATIO: 0.6,            // chủ bơm thêm vốn cho đạt 60% thì chạy lại
    GRACE_MS: 72 * HOUR,          // đóng băng quá 72 giờ mà chưa cứu được thì phá sản

    // --- Chợ cổ phần (người chơi mua bán lại với nhau) ---
    MARKET_MIN_ROD: 10,           // cấp cần câu tối thiểu để mua bán trên chợ (chặn tài khoản phụ mới tạo)
    MARKET_FEE_PCT: 3,            // phí 3% do người bán trả, bị đốt
    LOCK_MS: 24 * HOUR,           // cổ phần mới mua trên chợ bị khóa 24 giờ (chặn mua sát giờ chia cổ tức rồi bán ngay)
    DAY_BAND_PCT: 10,             // giá mỗi ngày chỉ được lệch ±10% so với giá tham chiếu (giá chốt hôm trước)
    ANCHOR_LO_PCT: 70,            // và luôn nằm trong 70%..130% giá neo (giá trị sổ sách mỗi cổ phần): chặn chuyển tiền bằng giá ảo
    ANCHOR_HI_PCT: 130,
    MAX_LISTINGS: 5,              // mỗi người tối đa 5 lệnh chờ cùng lúc (tin rao bán + lệnh mua chờ)
    BID_TTL_MS: 72 * HOUR,        // lệnh mua chờ tự hết hạn sau 72 giờ và hoàn tiền ký quỹ
    LISTING_TTL_MS: 7 * DAY,      // tin rao bán tự hết hạn sau 7 ngày (cổ phần vẫn của người bán)
    HISTORY_MS: 5 * DAY,          // lịch sử giá / giao dịch giữ 5 ngày cho biểu đồ
};

const LIVE = ['funding', 'active', 'frozen'];
const LIVE_SQL = `('${LIVE.join("','")}')`;

raw.exec(`
CREATE TABLE IF NOT EXISTS startups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id    TEXT NOT NULL,
    name        TEXT NOT NULL,
    fam         TEXT NOT NULL,
    status      TEXT NOT NULL,
    goal        INTEGER NOT NULL,
    capital     INTEGER NOT NULL,
    sold_shares INTEGER NOT NULL DEFAULT 0,
    vault       INTEGER NOT NULL DEFAULT 0,
    stock       INTEGER NOT NULL DEFAULT 0,
    price       INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    fund_ends   INTEGER NOT NULL,
    started_at  INTEGER NOT NULL DEFAULT 0,
    ends_at     INTEGER NOT NULL DEFAULT 0,
    last_tick   INTEGER NOT NULL DEFAULT 0,
    last_payout INTEGER NOT NULL DEFAULT 0,
    frozen_at   INTEGER NOT NULL DEFAULT 0,
    earned      INTEGER NOT NULL DEFAULT 0,
    paid        INTEGER NOT NULL DEFAULT 0,
    sold_units  INTEGER NOT NULL DEFAULT 0,
    burned      INTEGER NOT NULL DEFAULT 0,
    closed_at   INTEGER NOT NULL DEFAULT 0,
    mkt_price   INTEGER NOT NULL DEFAULT 0,
    ref_price   INTEGER NOT NULL DEFAULT 0,
    ref_at      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS startup_stakes (
    startup_id INTEGER NOT NULL,
    user_id    TEXT NOT NULL,
    shares     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (startup_id, user_id)
);
CREATE TABLE IF NOT EXISTS startup_notice (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    text       TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_startup_notice_user ON startup_notice (user_id, id);
CREATE INDEX IF NOT EXISTS idx_startup_status ON startups (status);
CREATE TABLE IF NOT EXISTS startup_listings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    startup_id INTEGER NOT NULL,
    seller_id  TEXT NOT NULL,
    shares     INTEGER NOT NULL,
    price      INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_startup_listings ON startup_listings (startup_id, price, id);
CREATE TABLE IF NOT EXISTS startup_lots (
    startup_id INTEGER NOT NULL,
    user_id    TEXT NOT NULL,
    shares     INTEGER NOT NULL,
    unlock_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_startup_lots ON startup_lots (startup_id, user_id);
CREATE TABLE IF NOT EXISTS startup_bids (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    startup_id INTEGER NOT NULL,
    buyer_id   TEXT NOT NULL,
    shares     INTEGER NOT NULL,
    price      INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_startup_bids ON startup_bids (startup_id, price, id);
CREATE TABLE IF NOT EXISTS startup_trades (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    startup_id INTEGER NOT NULL,
    price      INTEGER NOT NULL,
    qty        INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    buyer_id   TEXT NOT NULL,
    seller_id  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_startup_trades ON startup_trades (startup_id, at);
CREATE TABLE IF NOT EXISTS startup_snaps (
    startup_id INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    anchor     INTEGER NOT NULL,
    PRIMARY KEY (startup_id, at)
);
`);

// Database cũ (đã chạy bản trước khi có chợ): thêm cột còn thiếu, không đụng dữ liệu
{
    const have = raw.prepare('PRAGMA table_info(startups)').all().map((c) => c.name);
    for (const col of ['mkt_price', 'ref_price', 'ref_at']) {
        if (!have.includes(col)) raw.exec(`ALTER TABLE startups ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
    }
}

// Cột cho phát hành thêm: `shares` là TỔNG số cổ phần của từng dự án
{
    const have = raw.prepare('PRAGMA table_info(startups)').all().map((c) => c.name);
    const add = { shares: cfg.SHARES, offer_left: 0, offer_price: 0, offer_public_at: 0, offer_ends: 0, last_offer: 0, last_voyage: 0, last_result: 0, trips: 0, wins: 0 };
    for (const [col, def] of Object.entries(add)) {
        if (!have.includes(col)) raw.exec(`ALTER TABLE startups ADD COLUMN ${col} INTEGER NOT NULL DEFAULT ${def}`);
    }
}
raw.exec(`
CREATE TABLE IF NOT EXISTS startup_rights (
    startup_id INTEGER NOT NULL,
    user_id    TEXT NOT NULL,
    shares     INTEGER NOT NULL,
    PRIMARY KEY (startup_id, user_id)
);
`);

// Không giới hạn thời gian: bỏ hạn cho cả dự án đang chạy từ trước
if (!cfg.LIFE_MS) {
    raw.prepare("UPDATE startups SET ends_at = ? WHERE status IN ('active', 'frozen')").run(Number.MAX_SAFE_INTEGER);
}

// ---------- tiện ích ----------
function withTx(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
}

const qGet = raw.prepare('SELECT * FROM startups WHERE id = ?');
const qHolders = raw.prepare('SELECT user_id, shares FROM startup_stakes WHERE startup_id = ? AND shares > 0 ORDER BY shares DESC, user_id');
const qStake = raw.prepare('SELECT shares FROM startup_stakes WHERE startup_id = ? AND user_id = ?');
const qAddStake = raw.prepare(`INSERT INTO startup_stakes (startup_id, user_id, shares) VALUES (?, ?, ?)
    ON CONFLICT(startup_id, user_id) DO UPDATE SET shares = shares + excluded.shares`);
const qNotice = raw.prepare('INSERT INTO startup_notice (user_id, text, created_at) VALUES (?, ?, ?)');
const qSave = raw.prepare(`UPDATE startups SET status = ?, sold_shares = ?, vault = ?, stock = ?, price = ?, capital = ?,
    started_at = ?, ends_at = ?, last_tick = ?, last_payout = ?, frozen_at = ?, earned = ?, paid = ?, sold_units = ?,
    burned = ?, closed_at = ?, mkt_price = ?, ref_price = ?, ref_at = ?, goal = ?, shares = ?, offer_left = ?, offer_price = ?,
    offer_public_at = ?, offer_ends = ?, last_offer = ?,
    last_voyage = ?, last_result = ?, trips = ?, wins = ? WHERE id = ?`);

const save = (s) => qSave.run(s.status, s.sold_shares, s.vault, s.stock, s.price, s.capital, s.started_at, s.ends_at,
    s.last_tick, s.last_payout, s.frozen_at, s.earned, s.paid, s.sold_units, s.burned, s.closed_at, s.mkt_price, s.ref_price, s.ref_at,
    s.goal, s.shares, s.offer_left, s.offer_price, s.offer_public_at, s.offer_ends, s.last_offer,
    s.last_voyage, s.last_result, s.trips, s.wins, s.id);

const holders = (id) => qHolders.all(id);
const stakeOf = (id, uid) => qStake.get(id, uid)?.shares ?? 0;

function notify(uid, text, now) { qNotice.run(uid, text, now); }
function notifyAll(s, text, now) { for (const h of holders(s.id)) notify(h.user_id, text, now); }

// Đọc và xóa thông báo chưa đọc của một người. Trả về { texts, left }
function takeNotices(uid, limit = 8) {
    const rows = raw.prepare('SELECT id, text FROM startup_notice WHERE user_id = ? ORDER BY id LIMIT ?').all(uid, limit);
    if (rows.length) {
        const del = raw.prepare('DELETE FROM startup_notice WHERE id = ?');
        for (const r of rows) del.run(r.id);
    }
    const left = raw.prepare('SELECT COUNT(*) AS c FROM startup_notice WHERE user_id = ?').get(uid).c;
    return { texts: rows.map((r) => r.text), left };
}

// ---------- số liệu suy ra ----------
const sharePrice = (s) => s.goal / s.shares;
const unitsPerHour = (s) => Math.max(1, Math.floor(s.goal / cfg.CAP_DIV));
const stockMax = (s) => unitsPerHour(s) * cfg.STOCK_HOURS;
const upkeepPerHour = (s) => Math.max(1, Math.round((s.goal * cfg.UPKEEP_RATE) / 24));
const bookValue = (s) => s.vault + s.stock * cfg.UNIT_COST;      // tiền mặt + hàng tồn tính theo giá vốn
const health = (s) => bookValue(s) / s.goal;
const priceRange = () => [Math.ceil((M.TIER1_PRICE * cfg.PRICE_MIN_PCT) / 100), Math.floor((M.TIER1_PRICE * cfg.PRICE_MAX_PCT) / 100)];
const defaultPrice = () => Math.round((M.TIER1_PRICE * cfg.DEFAULT_PRICE_PCT) / 100);
const ownerShareRange = () => [Math.ceil((cfg.SHARES * cfg.OWNER_MIN_PCT) / 100), Math.floor((cfg.SHARES * cfg.OWNER_MAX_PCT) / 100)];
const investorCap = () => Math.floor((cfg.SHARES * cfg.INVESTOR_MAX_PCT) / 100);

function cleanName(text) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (t.length < cfg.NAME_MIN || t.length > cfg.NAME_MAX) return null;
    if (!/^[\p{L}\p{N} .'\-]+$/u.test(t)) return null;   // chặn @mention, markdown, link
    return t;
}

// ---------- hoàn tiền / chia tiền ----------
function refundAll(s, now, why) {
    const price = sharePrice(s);
    for (const h of holders(s.id)) {
        const back = h.shares * price;
        addEira(h.user_id, back);
        notify(h.user_id, `${why} Bạn được hoàn **${num(back)}** Eira.`, now);
    }
    s.vault = 0;
}

// Tất toán: chia hết kho cho cổ đông rồi đóng dự án. Hàng tồn bị hủy.
//   Kho >= vốn gốc: chia đều theo cổ phần. Kho < vốn gốc: nhà đầu tư được trả trước (tối đa số họ đã góp), chủ nhận phần còn lại (nếu có).
function liquidate(s, now, status) {
    const hs = holders(s.id);
    const price = sharePrice(s);
    const L = s.vault;
    let out = 0;
    const give = (h, amt) => {
        if (amt > 0) { addEira(h.user_id, amt); out += amt; }
        const put = Math.floor(h.shares * price);
        const word = status === 'closed' ? 'kết thúc' : 'phá sản';
        const diff = amt - put;
        notify(h.user_id, `Dự án **${s.name}** (#${s.id}) đã ${word}. Bạn nhận **${num(amt)}** Eira trên số vốn ${num(put)} ` +
            `(${diff >= 0 ? 'lãi' : 'lỗ'} ${num(Math.abs(diff))}).`, now);
    };
    if (L >= s.goal) {
        for (const h of hs) give(h, Math.floor((L * h.shares) / s.shares));
    } else {
        const inv = hs.filter((h) => h.user_id !== s.owner_id);
        const invShares = inv.reduce((a, h) => a + h.shares, 0);
        const invPool = Math.floor(Math.min(L, invShares * price));
        for (const h of inv) give(h, invShares ? Math.floor((invPool * h.shares) / invShares) : 0);
        for (const h of hs.filter((x) => x.user_id === s.owner_id)) give(h, L - invPool);
    }
    s.burned += L - out;       // phần dư do làm tròn bị đốt, để bảng cân đối khớp tuyệt đối
    s.vault = 0;
    s.stock = 0;
    clearOffer(s);
    s.status = status;
    s.closed_at = now;
    refundBids(s, now, `Dự án **${s.name}** (#${s.id}) đã ${status === 'closed' ? 'kết thúc' : 'phá sản'}.`);
    raw.prepare('DELETE FROM startup_listings WHERE startup_id = ?').run(s.id);
    raw.prepare('DELETE FROM startup_lots WHERE startup_id = ?').run(s.id);
}

function launch(s, now) {
    s.status = 'active';
    s.started_at = now;
    s.ends_at = cfg.LIFE_MS ? now + cfg.LIFE_MS : Number.MAX_SAFE_INTEGER;
    s.last_tick = now;
    s.last_payout = now;
    s.last_voyage = now;
    s.capital = s.goal;
    s.mkt_price = s.ref_price = Math.max(1, Math.round(sharePrice(s)));
    s.ref_at = now;
    notifyAll(s, `🎉 Dự án **${s.name}** (#${s.id}) đã đủ vốn **${num(s.goal)}** Eira và bắt đầu hoạt động!`, now);
}

// Chia lãi: chỉ chia phần lợi nhuận (giá trị sổ sách vượt vốn), luôn giữ lại tiền mặt tối thiểu, trừ thuế rồi chia theo cổ phần
function payout(s, te) {
    s.last_payout = te;
    const profit = bookValue(s) - s.capital;
    const minCash = Math.floor((s.goal * cfg.MIN_CASH_PCT) / 100);
    const pay = Math.floor(Math.min(profit, s.vault - minCash));
    if (pay <= 0) return;
    const tax = Math.floor(pay * cfg.TAX);
    const per = Math.floor((pay - tax) / s.shares);
    if (per < 1) return;
    const out = per * s.shares;
    s.vault -= out + tax;
    s.burned += tax;
    s.paid += out;
    for (const h of holders(s.id)) {
        addEira(h.user_id, per * h.shares);
        notify(h.user_id, `<a:eira_coin:1574962469946925106> Dự án **${s.name}** (#${s.id}) chia cổ tức: **+${num(per * h.shares)}** Eira (${num(per)} / cổ phần, đã trừ thuế).`, te);
    }
}

// Một giờ hoạt động của xưởng: hao hụt kho, phí vận hành, sản xuất, chia lãi (nếu đến kỳ), kiểm tra sức khỏe
// Một chuyến đi: quay thắng / thua, cộng trừ thẳng vào kho
function voyage(s, te) {
    const r = SHIP.ROUTES[s.fam];
    const won = randomInt(100) < r.winPct;
    const amount = Math.floor((s.goal * (won ? r.win : r.lose)) / 10_000);
    const delta = won ? amount : -Math.min(s.vault, amount);
    s.vault += delta;
    s.burned -= delta;
    s.last_voyage = te;
    s.last_result = delta;
    s.trips += 1;
    if (won) s.wins += 1;
}

function workshopStep(s, te) {
    if (s.stock > 0) s.stock -= Math.min(s.stock, Math.ceil(s.stock * cfg.DECAY));
    const up = Math.min(s.vault, upkeepPerHour(s));
    s.vault -= up; s.burned += up;

    if (te <= s.ends_at - cfg.STOP_PRODUCE_MS) {
        const room = stockMax(s) - s.stock;
        const afford = Math.floor(Math.max(0, s.vault - upkeepPerHour(s) * 24) / cfg.UNIT_COST);   // luôn chừa tiền vận hành 1 ngày
        const n = Math.max(0, Math.min(unitsPerHour(s), room, afford));
        s.vault -= n * cfg.UNIT_COST; s.burned += n * cfg.UNIT_COST; s.stock += n;
    }
}

function hourStep(s, te) {
    if (!isShip(s)) workshopStep(s, te);
    else if (te - s.last_voyage >= SHIP.VOYAGE_MS) voyage(s, te);

    if (te - s.last_payout >= cfg.PAYOUT_MS && te >= s.offer_ends) payout(s, te);   // đang phát hành thì hoãn chia
    raw.prepare('INSERT OR REPLACE INTO startup_snaps (startup_id, at, anchor) VALUES (?, ?, ?)').run(s.id, te, anchorPrice(s));

    if (health(s) < cfg.FREEZE_RATIO) {
        s.status = 'frozen';
        s.frozen_at = te;
        clearOffer(s);
        notifyAll(s, `🧊 Dự án **${s.name}** (#${s.id}) lỗ nặng nên bị **đóng băng** (giá trị còn ${Math.round(health(s) * 100)}% vốn). ` +
            `Chủ cần bơm thêm vốn trong ${Math.round(cfg.GRACE_MS / HOUR)} giờ, nếu không dự án sẽ phá sản.`, te);
    }
}

// Tua dự án đến thời điểm `now`. Sửa trực tiếp s (người gọi phải save).
function advance(s, now) {
    if (s.status === 'funding') {
        if (now >= s.fund_ends) {
            refundAll(s, now, `Dự án **${s.name}** (#${s.id}) không gọi đủ vốn nên đã đóng.`);
            s.status = 'failed';
            s.closed_at = now;
        }
        return;
    }
    if (s.status === 'active') {
        const until = Math.min(now, s.ends_at);
        while (s.status === 'active' && s.last_tick + HOUR <= until) {
            s.last_tick += HOUR;
            hourStep(s, s.last_tick);
        }
        if (s.status === 'active' && now >= s.ends_at) liquidate(s, now, 'closed');
    }
    if (s.status === 'frozen' && (now >= s.frozen_at + cfg.GRACE_MS || now >= s.ends_at)) liquidate(s, now, 'bankrupt');
    if (s.offer_ends && now >= s.offer_ends) clearOffer(s);
    rollMarket(s, now);
    expireOrders(s, now);
}

// Nạp dự án, tua đến now, trả về { s, done(res) }: done lưu s rồi trả res
function open(id, now) {
    const s = qGet.get(id);
    if (!s) return null;
    advance(s, now);
    return { s, done: (res) => { save(s); return res; } };
}

// ---------- hành động của người chơi ----------

// Lập dự án. dryRun: chỉ kiểm tra và tính chi phí, không ghi gì.
function create(ownerId, { name, goal, fam, ownerShares }, now = Date.now(), { dryRun = false } = {}) {
    return withTx(() => {
        const u = getUser(ownerId);
        if (u.rod_level < cfg.MIN_ROD_LEVEL) return { ok: false, reason: 'level', need: cfg.MIN_ROD_LEVEL, level: u.rod_level };
        const clean = cleanName(name);
        if (!clean) return { ok: false, reason: 'name' };
        if (!Number.isSafeInteger(goal) || goal < cfg.MIN_GOAL || goal > cfg.MAX_GOAL || goal % cfg.GOAL_STEP !== 0) return { ok: false, reason: 'goal' };
        const ship = Object.hasOwn(SHIP.ROUTES, fam);
        if (ship && goal > SHIP.MAX_GOAL) return { ok: false, reason: 'shipgoal', max: SHIP.MAX_GOAL };
        const family = ship ? { key: fam, title: SHIP.ROUTES[fam].title } : M.famOf(fam);
        if (!family) return { ok: false, reason: 'fam' };
        const [minS, maxS] = ownerShareRange();
        if (!Number.isInteger(ownerShares) || ownerShares < minS || ownerShares > maxS) return { ok: false, reason: 'oshares', min: minS, max: maxS };

        const busy = raw.prepare(`SELECT id FROM startups WHERE owner_id = ? AND status IN ${LIVE_SQL}`).get(ownerId);
        if (busy) return { ok: false, reason: 'busy', id: busy.id };
        const key = M.norm(clean);
        const dup = raw.prepare(`SELECT name FROM startups WHERE status IN ${LIVE_SQL}`).all().some((r) => M.norm(r.name) === key);
        const reserved = BF.FUNDS.some((f) => key === f.key || f.alias.includes(key) || M.norm(f.name) === key);   // không được mạo danh dự án do bot chạy
        if (dup || reserved) return { ok: false, reason: 'dupname' };

        const price = goal / cfg.SHARES;
        const stake = ownerShares * price;
        const fee = Math.max(cfg.LIST_FEE_MIN, Math.ceil(goal * cfg.LIST_FEE_PCT));
        const total = stake + fee;
        if (u.eira < total) return { ok: false, reason: 'money', cost: total, stake, fee };
        const info = { name: clean, family, goal, shares: ownerShares, price, stake, fee, total };
        if (dryRun) return { ok: true, dry: true, ...info };

        if (!spend(ownerId, total)) return { ok: false, reason: 'money', cost: total, stake, fee };
        const res = raw.prepare(`INSERT INTO startups (owner_id, name, fam, status, goal, capital, sold_shares, vault, price, created_at, fund_ends, burned)
            VALUES (?, ?, ?, 'funding', ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(ownerId, clean, fam, goal, goal, ownerShares, stake, defaultPrice(), now, now + cfg.FUND_MS, fee);
        const id = Number(res.lastInsertRowid);
        qAddStake.run(id, ownerId, ownerShares);
        const launched = ownerShares === cfg.SHARES;     // chủ gánh đủ 100% vốn: chạy luôn
        if (launched) {
            const s = qGet.get(id);
            launch(s, now);
            save(s);
        }
        return { ok: true, id, ...info, launched, fundEnds: now + cfg.FUND_MS };
    });
}

// Góp vốn: mua n cổ phần. Đủ 1000 cổ phần thì dự án chạy ngay.
function invest(userId, id, n, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.status !== 'funding') return done({ ok: false, reason: 'notfunding', status: s.status });
        if (!Number.isInteger(n) || n < 1) return done({ ok: false, reason: 'qty' });
        const remaining = cfg.SHARES - s.sold_shares;
        if (n > remaining) return done({ ok: false, reason: 'full', remaining });
        const isOwner = userId === s.owner_id;
        const cap = isOwner ? ownerShareRange()[1] : investorCap();
        const have = stakeOf(id, userId);
        if (have + n > cap) return done({ ok: false, reason: 'cap', cap, have, owner: isOwner });
        const price = sharePrice(s);
        const cost = n * price;
        if (!spend(userId, cost)) return done({ ok: false, reason: 'money', cost });
        qAddStake.run(id, userId, n);
        s.sold_shares += n;
        s.vault += cost;
        const launched = s.sold_shares === cfg.SHARES;
        if (launched) launch(s, now);
        return done({ ok: true, shares: n, cost, have: have + n, launched, s });
    });
}

// Chủ hủy khi còn đang gọi vốn: hoàn tiền cho mọi người (phí niêm yết đã đốt thì mất)
function cancel(ownerId, id, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.owner_id !== ownerId) return done({ ok: false, reason: 'owner' });
        if (s.status !== 'funding') return done({ ok: false, reason: 'notfunding', status: s.status });
        refundAll(s, now, `Chủ đã hủy dự án **${s.name}** (#${s.id}).`);
        s.status = 'cancelled';
        s.closed_at = now;
        return done({ ok: true });
    });
}

// Mua nguyên liệu bậc 1 từ xưởng (rẻ hơn cửa hàng bot)
function buy(userId, id, qty, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (isShip(s)) return done({ ok: false, reason: 'noshop' });
        if (s.status !== 'active') return done({ ok: false, reason: 'notactive', status: s.status });
        if (!Number.isInteger(qty) || qty < 1) return done({ ok: false, reason: 'qty' });
        if (qty > cfg.MAX_BUY) return done({ ok: false, reason: 'max', max: cfg.MAX_BUY });
        if (qty > s.stock) return done({ ok: false, reason: 'stock', stock: s.stock });
        const cost = qty * s.price;
        if (!spend(userId, cost)) return done({ ok: false, reason: 'money', cost });
        raw.prepare(`INSERT INTO materials (user_id, fam, tier, qty) VALUES (?, ?, 1, ?)
            ON CONFLICT(user_id, fam, tier) DO UPDATE SET qty = qty + excluded.qty`).run(userId, s.fam, qty);
        s.stock -= qty;
        s.vault += cost;
        s.earned += cost;
        s.sold_units += qty;
        return done({ ok: true, qty, cost, unit: s.price, fam: s.fam, saved: qty * (M.TIER1_PRICE - s.price) });
    });
}

// Chủ đổi giá bán trong khoảng cho phép
function setPrice(ownerId, id, price, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.owner_id !== ownerId) return done({ ok: false, reason: 'owner' });
        if (!LIVE.includes(s.status)) return done({ ok: false, reason: 'ended' });
        if (isShip(s)) return done({ ok: false, reason: 'noshop' });
        const [lo, hi] = priceRange();
        if (!Number.isInteger(price) || price < lo || price > hi) return done({ ok: false, reason: 'range', lo, hi });
        s.price = price;
        return done({ ok: true, price, lo, hi });
    });
}

// Chủ bơm thêm tiền mặt vào kho (không phát hành cổ phần mới, coi như chủ tự cứu dự án). Đủ RESUME_RATIO thì chạy lại.
function topUp(ownerId, id, amount, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.owner_id !== ownerId) return done({ ok: false, reason: 'owner' });
        if (s.status !== 'active' && s.status !== 'frozen') return done({ ok: false, reason: 'state', status: s.status });
        if (!Number.isSafeInteger(amount) || amount < 1) return done({ ok: false, reason: 'amount' });
        if (!spend(ownerId, amount)) return done({ ok: false, reason: 'money' });
        s.vault += amount;
        s.capital += amount;
        let resumed = false;
        if (s.status === 'frozen' && health(s) >= cfg.RESUME_RATIO) {
            s.status = 'active';
            s.frozen_at = 0;
            s.last_tick = Math.min(now, s.ends_at);
            resumed = true;
            notifyAll(s, `🔥 Chủ đã bơm vốn cứu dự án **${s.name}** (#${s.id}). Dự án hoạt động trở lại!`, now);
        }
        return done({ ok: true, amount, resumed, ratio: health(s) });
    });
}

// ================= CHỢ CỔ PHẦN =================
// Người chơi mua bán lại cổ phần với nhau qua tin rao bán và LỆNH MUA CHỜ (có ký quỹ). Chỉ chuyển tiền giữa hai ví + phí bị đốt,
// nên bảng cân đối (ví + kho dự án + tiền đã đốt + tiền ký quỹ lệnh mua) vẫn khớp tuyệt đối.
//   Giá neo        = giá trị sổ sách / số cổ phần (cập nhật theo sức khỏe dự án).
//   Giá tham chiếu = giá giao dịch chốt cuối ngày hôm trước. Mỗi ngày giá chỉ lệch ±DAY_BAND_PCT so với nó
//                    và luôn nằm trong ANCHOR_LO_PCT..ANCHOR_HI_PCT của giá neo (xung đột thì giá neo thắng).
//   Khớp lệnh      = ưu tiên giá tốt nhất, cùng giá thì ai đặt trước khớp trước. Giá khớp là giá của lệnh ĐÃ NẰM SẴN.
//   Chủ dự án không được bán cổ phần (khóa tới khi kết thúc). Cổ phần mới mua bị khóa LOCK_MS.
const anchorPrice = (s) => Math.max(1, Math.floor(bookValue(s) / s.shares));

function priceBand(s) {
    const anchor = anchorPrice(s);
    const ref = s.ref_price || anchor;
    let lo = Math.max(Math.ceil((ref * (100 - cfg.DAY_BAND_PCT)) / 100), Math.ceil((anchor * cfg.ANCHOR_LO_PCT) / 100));
    let hi = Math.min(Math.floor((ref * (100 + cfg.DAY_BAND_PCT)) / 100), Math.floor((anchor * cfg.ANCHOR_HI_PCT) / 100));
    if (lo > hi) {   // giá tham chiếu lệch quá xa giá trị thật: giá neo quyết định
        lo = Math.ceil((anchor * cfg.ANCHOR_LO_PCT) / 100);
        hi = Math.floor((anchor * cfg.ANCHOR_HI_PCT) / 100);
    }
    lo = Math.max(1, lo);
    return { lo, hi: Math.max(lo, hi), anchor, ref };
}

// Mỗi ngày chốt giá thị trường làm giá tham chiếu mới. Dự án cũ chưa có giá thì lấy giá neo.
function rollMarket(s, now) {
    if (s.status !== 'active' && s.status !== 'frozen') return;
    if (!s.mkt_price) { s.mkt_price = s.ref_price = anchorPrice(s); s.ref_at = now; return; }
    if (now - s.ref_at >= DAY) { s.ref_price = s.mkt_price; s.ref_at = now; }
}

const lockedOf = (id, uid, now) => raw.prepare('SELECT COALESCE(SUM(shares), 0) AS c FROM startup_lots WHERE startup_id = ? AND user_id = ? AND unlock_at > ?').get(id, uid, now).c;
const listedOf = (id, uid) => raw.prepare('SELECT COALESCE(SUM(shares), 0) AS c FROM startup_listings WHERE startup_id = ? AND seller_id = ?').get(id, uid).c;
const pendingBidShares = (id, uid) => raw.prepare('SELECT COALESCE(SUM(shares), 0) AS c FROM startup_bids WHERE startup_id = ? AND buyer_id = ?').get(id, uid).c;
const orderCount = (uid) => raw.prepare('SELECT COUNT(*) AS c FROM startup_listings WHERE seller_id = ?').get(uid).c
    + raw.prepare('SELECT COUNT(*) AS c FROM startup_bids WHERE buyer_id = ?').get(uid).c;
const levelOk = (uid) => getUser(uid).rod_level >= cfg.MARKET_MIN_ROD;
const buyerCap = (s, uid) => Math.floor((s.shares * (uid === s.owner_id ? cfg.OWNER_MAX_PCT : cfg.INVESTOR_MAX_PCT)) / 100);

function consumeListing(id, left) {
    if (left > 0) raw.prepare('UPDATE startup_listings SET shares = ? WHERE id = ?').run(left, id);
    else raw.prepare('DELETE FROM startup_listings WHERE id = ?').run(id);
}
function consumeBid(id, left) {
    if (left > 0) raw.prepare('UPDATE startup_bids SET shares = ? WHERE id = ?').run(left, id);
    else raw.prepare('DELETE FROM startup_bids WHERE id = ?').run(id);
}

// Tin rao bán hợp lệ (trong khung giá, giá <= maxPrice), rẻ nhất trước, cùng giá thì tin cũ trước
function planAsks(s, band, userId, n, maxPrice) {
    const rows = raw.prepare(`SELECT id, seller_id, shares, price FROM startup_listings
        WHERE startup_id = ? AND seller_id != ? AND price BETWEEN ? AND ? AND price <= ? ORDER BY price ASC, id ASC`)
        .all(s.id, userId, band.lo, band.hi, Math.min(maxPrice, band.hi));
    const fills = [];
    let left = n;
    for (const l of rows) {
        if (left <= 0) break;
        const qty = Math.min(l.shares, left, stakeOf(s.id, l.seller_id));
        if (qty <= 0) continue;
        fills.push({ listing: l.id, listingLeft: l.shares - qty, seller: l.seller_id, qty, price: l.price });
        left -= qty;
    }
    return { fills, left };
}

// Lệnh mua chờ hợp lệ (trong khung giá, giá >= minPrice), giá cao nhất trước, cùng giá thì lệnh cũ trước
function planBids(s, band, userId, n, minPrice, now) {
    const rows = raw.prepare(`SELECT id, buyer_id, shares, price FROM startup_bids
        WHERE startup_id = ? AND buyer_id != ? AND price BETWEEN ? AND ? AND price >= ? AND expires_at > ? ORDER BY price DESC, id ASC`)
        .all(s.id, userId, band.lo, band.hi, Math.max(minPrice, band.lo), now);
    const fills = [];
    let left = n;
    for (const b of rows) {
        if (left <= 0) break;
        const qty = Math.min(b.shares, left);
        fills.push({ bid: b.id, bidLeft: b.shares - qty, buyer: b.buyer_id, qty, price: b.price });
        left -= qty;
    }
    return { fills, left };
}

// Chuyển cổ phần + tiền cho một lần khớp. Người MUA đã trả tiền trước (trực tiếp hoặc ký quỹ), hàm này lo phần còn lại.
function settleFill(s, buyer, seller, qty, price, now) {
    const gross = qty * price;
    const fee = Math.floor((gross * cfg.MARKET_FEE_PCT) / 100);
    addEira(seller, gross - fee);
    raw.prepare('UPDATE startup_stakes SET shares = shares - ? WHERE startup_id = ? AND user_id = ?').run(qty, s.id, seller);
    qAddStake.run(s.id, buyer, qty);
    raw.prepare('INSERT INTO startup_lots (startup_id, user_id, shares, unlock_at) VALUES (?, ?, ?, ?)').run(s.id, buyer, qty, now + cfg.LOCK_MS);
    raw.prepare('INSERT INTO startup_trades (startup_id, price, qty, at, buyer_id, seller_id) VALUES (?, ?, ?, ?, ?, ?)').run(s.id, price, qty, now, buyer, seller);
    s.burned += fee;
    s.mkt_price = price;
    return { gross, fee, net: gross - fee };
}

const noteSold = (s, seller, qty, price, net, fee, now) =>
    notify(seller, `📈 Bán được **${qty}** cổ phần **${s.name}** (#${s.id}) giá ${num(price)}/cổ phần, nhận **${num(net)}** Eira (đã trừ phí ${num(fee)}).`, now);
const noteBought = (s, buyer, qty, price, now) =>
    notify(buyer, `📉 Lệnh mua của bạn khớp **${qty}** cổ phần **${s.name}** (#${s.id}) giá ${num(price)}/cổ phần (${num(qty * price)} Eira). Cổ phần bị khóa ${Math.round(cfg.LOCK_MS / HOUR)} giờ trước khi bán lại.`, now);

// Hoàn tiền ký quỹ mọi lệnh mua của dự án (khi dự án đóng)
function refundBids(s, now, why) {
    for (const b of raw.prepare('SELECT * FROM startup_bids WHERE startup_id = ?').all(s.id)) {
        const back = b.shares * b.price;
        addEira(b.buyer_id, back);
        notify(b.buyer_id, `${why} Lệnh mua ${b.shares} cổ phần giá ${num(b.price)} đã hủy, hoàn **${num(back)}** Eira.`, now);
    }
    raw.prepare('DELETE FROM startup_bids WHERE startup_id = ?').run(s.id);
}

// Lệnh mua quá hạn thì hoàn tiền; tin rao quá hạn thì gỡ (cổ phần vẫn của người bán)
function expireOrders(s, now) {
    if (s.status !== 'active' && s.status !== 'frozen') return;
    for (const b of raw.prepare('SELECT * FROM startup_bids WHERE startup_id = ? AND expires_at <= ?').all(s.id, now)) {
        const back = b.shares * b.price;
        addEira(b.buyer_id, back);
        notify(b.buyer_id, `⌛ Lệnh mua ${b.shares} cổ phần **${s.name}** (#${s.id}) giá ${num(b.price)} đã hết hạn, hoàn **${num(back)}** Eira.`, now);
        raw.prepare('DELETE FROM startup_bids WHERE id = ?').run(b.id);
    }
    for (const l of raw.prepare('SELECT * FROM startup_listings WHERE startup_id = ? AND created_at <= ?').all(s.id, now - cfg.LISTING_TTL_MS)) {
        notify(l.seller_id, `⌛ Tin rao ${l.shares} cổ phần **${s.name}** (#${s.id}) giá ${num(l.price)} đã hết hạn sau ${Math.round(cfg.LISTING_TTL_MS / DAY)} ngày. Cổ phần vẫn thuộc về bạn.`, now);
        raw.prepare('DELETE FROM startup_listings WHERE id = ?').run(l.id);
    }
}

// Mua n cổ phần NGAY từ các tin rao rẻ nhất trong khung giá hợp lệ. Mua trọn n hoặc không mua gì, không để lại lệnh chờ.
//   maxPrice: giá tối đa chấp nhận cho mỗi cổ phần (tin rao đắt hơn bị bỏ qua)
//   dryRun: chỉ báo giá, không ghi gì
function marketBuy(userId, id, n, { maxPrice = Infinity, dryRun = false } = {}, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.status !== 'active' && s.status !== 'frozen') return done({ ok: false, reason: 'notmarket', status: s.status });
        if (!levelOk(userId)) return done({ ok: false, reason: 'level', need: cfg.MARKET_MIN_ROD });
        if (!Number.isInteger(n) || n < 1) return done({ ok: false, reason: 'qty' });
        const have = stakeOf(id, userId), pending = pendingBidShares(id, userId), cap = buyerCap(s, userId);
        if (have + pending + n > cap) return done({ ok: false, reason: 'cap', cap, have, pending });

        const band = priceBand(s);
        const { fills, left } = planAsks(s, band, userId, n, maxPrice);
        if (left > 0) return done({ ok: false, reason: 'depth', available: n - left, band });

        const total = fills.reduce((a, f) => a + f.qty * f.price, 0);
        const info = { ok: true, n, total, avg: total / n, worst: fills[fills.length - 1].price, fills, band, anchor: band.anchor };
        if (dryRun) return done({ ...info, dry: true });
        if (!spend(userId, total)) return done({ ok: false, reason: 'money', cost: total });

        let fees = 0;
        for (const f of fills) {
            const r = settleFill(s, userId, f.seller, f.qty, f.price, now);
            fees += r.fee;
            consumeListing(f.listing, f.listingLeft);
            noteSold(s, f.seller, f.qty, f.price, r.net, r.fee, now);
        }
        return done({ ...info, fees, have: have + n });
    });
}

// LỆNH MUA CÓ GIÁ: khớp ngay với các tin rao có giá <= price (mua ở giá của tin rao), phần chưa khớp nằm chờ và TIỀN BỊ GIỮ (ký quỹ).
function placeBid(userId, id, n, price, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.status !== 'active' && s.status !== 'frozen') return done({ ok: false, reason: 'notmarket', status: s.status });
        if (!levelOk(userId)) return done({ ok: false, reason: 'level', need: cfg.MARKET_MIN_ROD });
        if (!Number.isInteger(n) || n < 1) return done({ ok: false, reason: 'qty' });
        const band = priceBand(s);
        if (!Number.isInteger(price) || price < band.lo || price > band.hi) return done({ ok: false, reason: 'range', lo: band.lo, hi: band.hi });
        const have = stakeOf(id, userId), pending = pendingBidShares(id, userId), cap = buyerCap(s, userId);
        if (have + pending + n > cap) return done({ ok: false, reason: 'cap', cap, have, pending });

        const { fills, left } = planAsks(s, band, userId, n, price);
        if (left > 0 && orderCount(userId) >= cfg.MAX_LISTINGS) return done({ ok: false, reason: 'toomany', max: cfg.MAX_LISTINGS });
        const fillCost = fills.reduce((a, f) => a + f.qty * f.price, 0);
        const escrow = left * price;
        if (!spend(userId, fillCost + escrow)) return done({ ok: false, reason: 'money', cost: fillCost + escrow });

        let fees = 0;
        for (const f of fills) {
            const r = settleFill(s, userId, f.seller, f.qty, f.price, now);
            fees += r.fee;
            consumeListing(f.listing, f.listingLeft);
            noteSold(s, f.seller, f.qty, f.price, r.net, r.fee, now);
        }
        if (left > 0) {
            raw.prepare('INSERT INTO startup_bids (startup_id, buyer_id, shares, price, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
                .run(id, userId, left, price, now, now + cfg.BID_TTL_MS);
        }
        return done({
            ok: true, n, price, filled: n - left, fillCost, avg: n - left ? fillCost / (n - left) : 0, rest: left, escrow, fees,
            expiresAt: left > 0 ? now + cfg.BID_TTL_MS : 0, band, have: have + n - left, s,
        });
    });
}

// RAO BÁN n cổ phần. price bỏ trống thì rao theo giá thị trường (kẹp vào khung giá hôm nay).
// Khớp ngay với các lệnh mua chờ có giá >= price (bán ở giá của lệnh mua), phần chưa khớp thành tin rao.
function listShares(userId, id, n, price = null, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.status !== 'active' && s.status !== 'frozen') return done({ ok: false, reason: 'notmarket', status: s.status });
        if (userId === s.owner_id) return done({ ok: false, reason: 'owner' });
        if (!levelOk(userId)) return done({ ok: false, reason: 'level', need: cfg.MARKET_MIN_ROD });
        if (!Number.isInteger(n) || n < 1) return done({ ok: false, reason: 'qty' });
        const band = priceBand(s);
        let p = price;
        if (p == null) p = Math.min(band.hi, Math.max(band.lo, s.mkt_price || band.anchor));
        else if (!Number.isInteger(p) || p < band.lo || p > band.hi) return done({ ok: false, reason: 'range', lo: band.lo, hi: band.hi });

        const locked = lockedOf(id, userId, now), listed = listedOf(id, userId);
        const available = stakeOf(id, userId) - locked - listed;
        if (n > available) return done({ ok: false, reason: 'avail', available: Math.max(0, available), locked, listed });

        const { fills, left } = planBids(s, band, userId, n, p, now);
        if (left > 0 && orderCount(userId) >= cfg.MAX_LISTINGS) return done({ ok: false, reason: 'toomany', max: cfg.MAX_LISTINGS });
        let net = 0, fee = 0, gross = 0;
        for (const f of fills) {
            const r = settleFill(s, f.buyer, userId, f.qty, f.price, now);
            net += r.net; fee += r.fee; gross += r.gross;
            consumeBid(f.bid, f.bidLeft);
            noteBought(s, f.buyer, f.qty, f.price, now);
        }
        if (left > 0) raw.prepare('INSERT INTO startup_listings (startup_id, seller_id, shares, price, created_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, left, p, now);
        return done({ ok: true, n, price: p, band, s, sold: n - left, gross, net, fee, rest: left });
    });
}

// Rút mọi tin rao VÀ lệnh mua chờ của người này ở một dự án (lệnh mua được hoàn tiền ký quỹ)
function cancelOrders(userId, id, now = Date.now()) {
    return withTx(() => {
        const l = raw.prepare('DELETE FROM startup_listings WHERE startup_id = ? AND seller_id = ?').run(id, userId);
        let refund = 0, bids = 0;
        for (const b of raw.prepare('SELECT * FROM startup_bids WHERE startup_id = ? AND buyer_id = ?').all(id, userId)) {
            refund += b.shares * b.price; bids++;
        }
        if (refund > 0) addEira(userId, refund);
        raw.prepare('DELETE FROM startup_bids WHERE startup_id = ? AND buyer_id = ?').run(id, userId);
        const count = Number(l.changes) + bids;
        return { ok: count > 0, count, listings: Number(l.changes), bids, refund };
    });
}

// Mọi lệnh chờ của một người (tin rao + lệnh mua), mới nhất trước
function myOrders(userId) {
    const asks = raw.prepare(`SELECT 'ask' AS kind, l.id, l.startup_id, l.shares, l.price, l.created_at, s.name FROM startup_listings l JOIN startups s ON s.id = l.startup_id WHERE l.seller_id = ?`).all(userId);
    const bids = raw.prepare(`SELECT 'bid' AS kind, b.id, b.startup_id, b.shares, b.price, b.created_at, s.name FROM startup_bids b JOIN startups s ON s.id = b.startup_id WHERE b.buyer_id = ?`).all(userId);
    return [...asks, ...bids].sort((a, b) => b.created_at - a.created_at);
}

// Sổ lệnh: 3 giá bán thấp nhất và 3 giá mua cao nhất trong khung giá hợp lệ (gộp theo giá)
function orderBook(s, band, now) {
    const asks = raw.prepare(`SELECT price, SUM(shares) AS shares FROM startup_listings WHERE startup_id = ? AND price BETWEEN ? AND ? GROUP BY price ORDER BY price ASC LIMIT 3`).all(s.id, band.lo, band.hi);
    const bids = raw.prepare(`SELECT price, SUM(shares) AS shares FROM startup_bids WHERE startup_id = ? AND price BETWEEN ? AND ? AND expires_at > ? GROUP BY price ORDER BY price DESC LIMIT 3`).all(s.id, band.lo, band.hi, now);
    return { asks, bids };
}

// Bảng thị trường: giá, biến động ngày, giá neo, tin rao rẻ nhất, cổ phần của người xem, chỉ số chung
function marketBoard(userId, limit = 200, now = Date.now()) {
    const rows = raw.prepare(`SELECT * FROM startups WHERE status IN ${LIVE_SQL} ORDER BY (status = 'funding') ASC, id DESC LIMIT ?`).all(limit);
    const askQ = raw.prepare(`SELECT price, SUM(shares) AS shares FROM startup_listings WHERE startup_id = ? AND price BETWEEN ? AND ? GROUP BY price ORDER BY price ASC LIMIT 1`);
    const out = [];
    let idx = 0, idxN = 0;
    for (const s of rows) {
        const row = { s, mine: stakeOf(s.id, userId) };
        if (s.status === 'active' || s.status === 'frozen') {
            const band = priceBand(s);
            row.price = s.mkt_price || band.anchor;
            row.anchor = band.anchor;
            row.band = band;
            row.change = s.ref_price ? row.price / s.ref_price - 1 : 0;
            row.ask = askQ.get(s.id, band.lo, band.hi) || null;
            idx += row.price / sharePrice(s);
            idxN++;
        }
        out.push(row);
    }
    const orders = myOrders(userId);
    return { rows: out, index: idxN ? (idx / idxN) * 100 : null, orders, listings: orders };
}

// Dữ liệu cho màn hình một dự án: dự án (đã tua đến now), lịch sử 5 ngày, khung giá, sổ lệnh, phần của người xem
function chartData(id, userId, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return null;
        const { s, done } = o;
        done(null);
        const since = now - cfg.HISTORY_MS;
        const live = s.status === 'active' || s.status === 'frozen';
        const band = live ? priceBand(s) : null;
        return {
            s: { ...s }, live, band, now, since,
            price: s.mkt_price || (band ? band.anchor : 0),
            trades: raw.prepare('SELECT at, price, qty FROM startup_trades WHERE startup_id = ? AND at >= ? ORDER BY at, id').all(id, since),
            snaps: raw.prepare('SELECT at, anchor FROM startup_snaps WHERE startup_id = ? AND at >= ? ORDER BY at').all(id, since),
            book: live ? orderBook(s, band, now) : { asks: [], bids: [] },
            mine: {
                shares: stakeOf(id, userId),
                locked: lockedOf(id, userId, now),
                listed: listedOf(id, userId),
                pendingBuy: pendingBidShares(id, userId),
                orders: myOrders(userId).filter((x) => x.startup_id === id),
            },
        };
    });
}

// ================= PHÁT HÀNH THÊM & ĐÓNG DỰ ÁN =================
// Phát hành thêm: chia hết lời đang chia được, rồi bán cổ phần MỚI với giá = giá trị sổ sách / số cổ phần.
// Tiền vào kho dự án, vốn (goal, capital) tăng tương ứng nên xưởng sản xuất được nhiều hơn.
// Mua được bao nhiêu phát hành bấy nhiêu. Trong thời gian phát hành không chia cổ tức.
function clearOffer(s) {
    s.offer_left = 0; s.offer_price = 0; s.offer_public_at = 0; s.offer_ends = 0;
    raw.prepare('DELETE FROM startup_rights WHERE startup_id = ?').run(s.id);
}

// Số cổ phần tối đa một đợt: theo ISSUE_MAX_PCT, chủ không bị pha loãng dưới OWNER_MIN_PCT, vốn không vượt MAX_GOAL
function issueMax(s, price) {
    const byPct = Math.floor((s.shares * cfg.ISSUE_MAX_PCT) / 100);
    const byOwner = Math.floor((stakeOf(s.id, s.owner_id) * 100) / cfg.OWNER_MIN_PCT) - s.shares;
    const byGoal = Math.floor(((isShip(s) ? SHIP.MAX_GOAL : cfg.MAX_GOAL) - s.goal) / price);
    return Math.max(0, Math.min(byPct, byOwner, byGoal));
}

function openOffer(ownerId, id, n, now = Date.now(), { dryRun = false } = {}) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.owner_id !== ownerId) return done({ ok: false, reason: 'owner' });
        if (s.status !== 'active') return done({ ok: false, reason: 'notactive' });
        if (s.offer_left > 0) return done({ ok: false, reason: 'open', ends: s.offer_ends });
        const readyAt = Math.max(s.started_at + cfg.ISSUE_MIN_AGE_MS, s.last_offer ? s.last_offer + cfg.ISSUE_GAP_MS : 0);
        if (now < readyAt) return done({ ok: false, reason: 'wait', readyAt });
        if (!dryRun) payout(s, now);    // chia lời cũ trước để người mới không hưởng
        const price = Math.max(1, Math.ceil(bookValue(s) / s.shares));
        const max = issueMax(s, price);
        if (!Number.isInteger(n) || n < 1 || n > max) return done({ ok: false, reason: 'qty', max });
        const others = holders(id).some((h) => h.user_id !== s.owner_id);
        const publicAt = others ? now + cfg.ISSUE_PRIORITY_MS : now;
        const info = { ok: true, id, name: s.name, n, price, total: n * price, publicAt, ends: publicAt + cfg.ISSUE_PUBLIC_MS };
        if (dryRun) return done(info);

        clearOffer(s);
        s.offer_left = n; s.offer_price = price; s.offer_public_at = publicAt; s.offer_ends = info.ends; s.last_offer = now;
        const ins = raw.prepare('INSERT INTO startup_rights (startup_id, user_id, shares) VALUES (?, ?, ?)');
        for (const h of holders(id)) {
            const right = Math.floor((n * h.shares) / s.shares);
            if (right > 0) ins.run(id, h.user_id, right);
        }
        notifyAll(s, `📣 Dự án **${s.name}** (#${s.id}) phát hành thêm **${n}** cổ phần giá ${num(price)}. ` +
            `Mua bằng \`estartup muathem ${s.id} <số>\`.${others ? ` Cổ đông cũ được mua trước ${Math.round(cfg.ISSUE_PRIORITY_MS / HOUR)} giờ.` : ''}`, now);
        return done(info);
    });
}

function buyOffer(userId, id, n, now = Date.now(), { dryRun = false } = {}) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.status !== 'active' || s.offer_left <= 0) return done({ ok: false, reason: 'nooffer' });
        if (!levelOk(userId)) return done({ ok: false, reason: 'level', need: cfg.MARKET_MIN_ROD });
        if (!Number.isInteger(n) || n < 1) return done({ ok: false, reason: 'qty' });
        if (n > s.offer_left) return done({ ok: false, reason: 'left', left: s.offer_left });
        const priority = now < s.offer_public_at;
        const right = raw.prepare('SELECT shares FROM startup_rights WHERE startup_id = ? AND user_id = ?').get(id, userId)?.shares ?? 0;
        if (priority) {
            if (n > right) return done({ ok: false, reason: 'right', right, publicAt: s.offer_public_at });
        } else {
            // sau giai đoạn ưu tiên: giới hạn % tính trên tổng cổ phần sau khi mua
            const pct = userId === s.owner_id ? cfg.OWNER_MAX_PCT : cfg.INVESTOR_MAX_PCT;
            const cap = Math.floor(((s.shares + n) * pct) / 100);
            const have = stakeOf(id, userId) + pendingBidShares(id, userId);
            if (have + n > cap) return done({ ok: false, reason: 'cap', cap, have });
        }
        const cost = n * s.offer_price;
        if (dryRun) return done({ ok: true, name: s.name, n, price: s.offer_price, cost });
        if (!spend(userId, cost)) return done({ ok: false, reason: 'money', cost });

        qAddStake.run(id, userId, n);
        raw.prepare('INSERT INTO startup_lots (startup_id, user_id, shares, unlock_at) VALUES (?, ?, ?, ?)').run(id, userId, n, now + cfg.LOCK_MS);
        if (priority) raw.prepare('UPDATE startup_rights SET shares = shares - ? WHERE startup_id = ? AND user_id = ?').run(n, id, userId);
        s.shares += n;
        s.sold_shares += n;
        s.vault += cost;
        s.goal += cost;
        s.capital += cost;
        s.offer_left -= n;
        const price = s.offer_price;
        if (s.offer_left === 0) clearOffer(s);
        return done({ ok: true, name: s.name, n, price, cost, have: stakeOf(id, userId), shares: s.shares });
    });
}

// Chủ tự đóng dự án: chia tiền trong kho theo luật tất toán, hàng tồn bị hủy
function closeProject(ownerId, id, now = Date.now(), { dryRun = false } = {}) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return { ok: false, reason: 'none' };
        const { s, done } = o;
        if (s.owner_id !== ownerId) return done({ ok: false, reason: 'owner' });
        if (s.status !== 'active' && s.status !== 'frozen') return done({ ok: false, reason: 'notrunning' });
        if (s.offer_left > 0) return done({ ok: false, reason: 'offer', ends: s.offer_ends });
        const readyAt = s.started_at + cfg.CLOSE_MIN_AGE_MS;
        if (now < readyAt) return done({ ok: false, reason: 'wait', readyAt });
        const info = { ok: true, name: s.name, vault: s.vault, stock: s.stock };
        if (!dryRun) liquidate(s, now, 'closed');
        return done(info);
    });
}

// ---------- đọc dữ liệu ----------
function getView(id, now = Date.now()) {
    return withTx(() => {
        const o = open(id, now);
        if (!o) return null;
        const { s, done } = o;
        done(null);
        return { ...s, holders: holders(id), sharePrice: sharePrice(s), perHour: unitsPerHour(s), stockMax: stockMax(s), book: bookValue(s), health: health(s) };
    });
}

function listLive(limit = 15) {
    return raw.prepare(`SELECT * FROM startups WHERE status IN ${LIVE_SQL} ORDER BY (status = 'funding') DESC, created_at DESC LIMIT ?`).all(limit);
}

// Dự án người này đang tham gia (đang chạy) và vài dự án đã kết thúc gần nhất
function myStartups(uid) {
    const live = raw.prepare(`SELECT s.*, k.shares AS my_shares FROM startup_stakes k JOIN startups s ON s.id = k.startup_id
        WHERE k.user_id = ? AND k.shares > 0 AND s.status IN ${LIVE_SQL} ORDER BY s.id DESC`).all(uid);
    const past = raw.prepare(`SELECT s.*, k.shares AS my_shares FROM startup_stakes k JOIN startups s ON s.id = k.startup_id
        WHERE k.user_id = ? AND k.shares > 0 AND s.status NOT IN ${LIVE_SQL} ORDER BY s.closed_at DESC LIMIT 5`).all(uid);
    return { live, past };
}

// Dự án đang sống (gọi vốn / chạy / đóng băng) mà người này làm chủ, hoặc null. Mỗi người chỉ có một dự án một lúc.
function ownerProject(uid) {
    return raw.prepare(`SELECT id FROM startups WHERE owner_id = ? AND status IN ${LIVE_SQL}`).get(uid)?.id ?? null;
}

// Quét mọi dự án đang chạy (gọi định kỳ). Lỗi một dự án không chặn các dự án khác.
function sweep(now = Date.now()) {
    raw.prepare('DELETE FROM startup_notice WHERE created_at < ?').run(now - 30 * DAY);   // dọn thông báo quá 30 ngày chưa ai đọc
    raw.prepare('DELETE FROM startup_trades WHERE at < ?').run(now - cfg.HISTORY_MS);       // dọn lịch sử giá quá 5 ngày
    raw.prepare('DELETE FROM startup_snaps WHERE at < ?').run(now - cfg.HISTORY_MS);
    const ids = raw.prepare(`SELECT id FROM startups WHERE status IN ${LIVE_SQL}`).all().map((r) => r.id);
    let n = 0;
    for (const id of ids) {
        try { withTx(() => { const o = open(id, now); if (o) o.done(null); }); n++; }
        catch (e) { console.error(`[startup] lỗi khi quét dự án #${id}:`, e); }
    }
    return n;
}

const SWEEP_MS = 5 * 60 * 1000;
function startSweeper() {
    sweep();   // bắt kịp ngay khi khởi động (bot tắt lâu thì tua đủ từng giờ)
    const t = setInterval(() => sweep(), SWEEP_MS);
    t.unref?.();
    console.log('[startup] Đã bật bộ quét khởi nghiệp.');
    return t;
}

module.exports = {
    cfg, SHIP, isShip, LIVE, HOUR, DAY,
    create, invest, cancel, buy, setPrice, topUp, openOffer, buyOffer, closeProject,
    getView, listLive, myStartups, ownerProject, takeNotices, sweep, startSweeper,
    marketBuy, placeBid, listShares, cancelOrders, cancelListings: cancelOrders, marketBoard, myOrders, myListings: myOrders, chartData, priceBand, anchorPrice,
    sharePrice, unitsPerHour, stockMax, upkeepPerHour, bookValue, health, priceRange, defaultPrice, ownerShareRange, investorCap, cleanName,
};