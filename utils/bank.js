// utils/bank.js: két sắt (ngân hàng). Tiền gửi vào đây không nằm trong ví nên không bị trộm / cướp.
// Mỗi người một két, sức chứa = BASE_CAPACITY + bonus. bonus để dành cho việc nâng cấp két sau này (mặc định 0),
// nên đổi BASE_CAPACITY ở đây là đổi sức chứa của tất cả mọi người. Bảng tạo tự động khi nạp file, không đụng vào bảng cũ.
// Gửi và rút đều chạy trong một giao dịch: tiền không bao giờ bị mất hay nhân đôi giữa ví và két.
const { raw, getUser, spend, addEira } = require('./db');

const BASE_CAPACITY = 2_500_000;   // két sắt ban đầu chứa tối đa 2 triệu 5

raw.exec(`CREATE TABLE IF NOT EXISTS bank_accounts (
    user_id TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0,
    bonus   INTEGER NOT NULL DEFAULT 0
)`);

// { balance, bonus, capacity, free }: free = còn chứa thêm được bao nhiêu
function getBank(id) {
    getUser(id);
    const r = raw.prepare('SELECT balance, bonus FROM bank_accounts WHERE user_id = ?').get(id) ?? { balance: 0, bonus: 0 };
    const capacity = BASE_CAPACITY + r.bonus;
    return { balance: r.balance, bonus: r.bonus, capacity, free: Math.max(0, capacity - r.balance) };
}

// Gửi `amount` Eira từ ví vào két. Trả về { ok, reason?, bank, wallet }.
//   reason: 'amount' (số tiền sai) | 'full' (vượt sức chứa, kèm free) | 'money' (ví không đủ)
function deposit(id, amount) {
    if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, reason: 'amount' };
    raw.exec('BEGIN');
    try {
        const b = getBank(id);
        if (amount > b.free) { raw.exec('ROLLBACK'); return { ok: false, reason: 'full', free: b.free }; }
        if (!spend(id, amount)) { raw.exec('ROLLBACK'); return { ok: false, reason: 'money' }; }
        raw.prepare(`INSERT INTO bank_accounts (user_id, balance) VALUES (?, ?)
            ON CONFLICT(user_id) DO UPDATE SET balance = balance + excluded.balance`).run(id, amount);
        raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
    return { ok: true, amount, bank: getBank(id), wallet: getUser(id).eira };
}

// Rút `amount` Eira từ két về ví. Trả về { ok, reason?, bank, wallet }.  reason: 'amount' | 'bank' (két không đủ)
function withdraw(id, amount) {
    if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, reason: 'amount' };
    raw.exec('BEGIN');
    try {
        const b = getBank(id);
        if (amount > b.balance) { raw.exec('ROLLBACK'); return { ok: false, reason: 'bank', balance: b.balance }; }
        raw.prepare('UPDATE bank_accounts SET balance = balance - ? WHERE user_id = ?').run(amount, id);
        addEira(id, amount);
        raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
    return { ok: true, amount, bank: getBank(id), wallet: getUser(id).eira };
}

// Tăng sức chứa (dành cho nâng cấp két sau này)
function addCapacity(id, extra) {
    getUser(id);
    raw.prepare(`INSERT INTO bank_accounts (user_id, bonus) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET bonus = bonus + excluded.bonus`).run(id, Math.floor(extra));
    return getBank(id);
}

module.exports = { BASE_CAPACITY, getBank, deposit, withdraw, addCapacity };