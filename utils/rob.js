// utils/rob.js: cơ chế ăn cướp (lệnh ecuop). Chỉ cướp được tiền trong VÍ; tiền trong két sắt (utils/bank.js) không bao giờ bị đụng tới.
// Mỗi lần ra tay (cách nhau COOLDOWN_MS) có 2 kết cục:
//   40% THÀNH CÔNG: cướp ngẫu nhiên LOOT_MIN_PCT% - LOOT_MAX_PCT% số tiền trong ví nạn nhân.
//   60% BỊ BẮT:     đền cho nạn nhân FINE_RATIO số tiền định cướp (tối đa bằng số tiền trong ví kẻ cướp).
//                   Không đủ tiền đền thì bị giam, chờ thêm JAIL_MS.
// Tiền chỉ chuyển qua lại giữa hai người. Mọi thứ chạy trong một giao dịch.
// Thời gian chờ lưu trong database nên bot khởi động lại vẫn còn.
const crypto = require('node:crypto');
const { raw, getUser } = require('./db');

const cfg = {
    COOLDOWN_MS: 60 * 60 * 1000,        // kẻ cướp nghỉ giữa các lần ra tay
    JAIL_MS: 2 * 60 * 60 * 1000,        // không đủ tiền đền: chờ thêm chừng này (0 = tắt)
    SAME_TARGET_MS: 60 * 60 * 1000,     // không nhắm lại cùng một người trong chừng này
    MIN_VICTIM: 100,                    // ví nạn nhân phải có ít nhất chừng này
    MIN_ROBBER: 1000,                   // ví kẻ cướp phải có ít nhất chừng này (để đền nếu bị bắt)
    LOOT_MIN_PCT: 1,                    // cướp ít nhất 1% ví nạn nhân
    LOOT_MAX_PCT: 40,                   // cướp tối đa 40% ví nạn nhân
    FINE_RATIO: 0.5,                    // bị bắt: đền 50% số tiền định cướp
    W_SUCCESS: 40,                      // % thành công, còn lại bị bắt
};

raw.exec(`CREATE TABLE IF NOT EXISTS rob_state (
    user_id TEXT PRIMARY KEY,
    last_attempt INTEGER NOT NULL DEFAULT 0,
    shield_until INTEGER NOT NULL DEFAULT 0
)`);
raw.exec(`CREATE TABLE IF NOT EXISTS rob_pairs (
    robber_id TEXT NOT NULL,
    victim_id TEXT NOT NULL,
    last_at INTEGER NOT NULL,
    PRIMARY KEY (robber_id, victim_id)
)`);

const hasUser = (id) => !!raw.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
const state = (id) => raw.prepare('SELECT last_attempt FROM rob_state WHERE user_id = ?').get(id) ?? { last_attempt: 0 };

// Còn phải chờ bao lâu mới ra tay được lần nữa (0 nếu được)
function cooldownLeft(robberId, now = Date.now()) {
    return Math.max(0, cfg.COOLDOWN_MS - (now - state(robberId).last_attempt));
}

// Chọn kết cục theo tỉ lệ. u = số nguyên 0..99
const pickOutcome = (u) => (u < cfg.W_SUCCESS ? 'success' : 'caught');

// Ra tay. rng(n) trả về số nguyên 0..n-1 (mặc định crypto; có thể thay khi kiểm thử).
// Trả về { ok: false, reason, wait? } khi chưa được phép, hoặc { ok: true, outcome, jailed, amount, intended, robberWallet, victimWallet }.
//   reason: 'self' | 'novictim' | 'cooldown' | 'same' | 'victim_poor'   (wait = số ms phải chờ)
function attempt(robberId, victimId, now = Date.now(), rng = (n) => crypto.randomInt(n)) {
    if (robberId === victimId) return { ok: false, reason: 'self' };
    if (!hasUser(victimId)) return { ok: false, reason: 'novictim' };
    getUser(robberId);

    raw.exec('BEGIN');
    const stop = (res) => { raw.exec('ROLLBACK'); return { ok: false, ...res }; };
    try {
        const sinceLast = now - state(robberId).last_attempt;
        if (sinceLast < cfg.COOLDOWN_MS) return stop({ reason: 'cooldown', wait: cfg.COOLDOWN_MS - sinceLast });
        const pair = raw.prepare('SELECT last_at FROM rob_pairs WHERE robber_id = ? AND victim_id = ?').get(robberId, victimId);
        if (pair && now - pair.last_at < cfg.SAME_TARGET_MS) return stop({ reason: 'same', wait: cfg.SAME_TARGET_MS - (now - pair.last_at) });

        const R = getUser(robberId).eira;
        const V = getUser(victimId).eira;
        if (V < cfg.MIN_VICTIM) return stop({ reason: 'victim_poor' });

        if (R < cfg.MIN_ROBBER) return stop({ reason: 'robber_poor' });

        const outcome = pickOutcome(rng(100));
        const minLoot = Math.max(1, Math.floor((V * cfg.LOOT_MIN_PCT) / 100));
        const maxLoot = Math.max(minLoot, Math.floor((V * cfg.LOOT_MAX_PCT) / 100));
        // Không định cướp quá mức kẻ cướp đủ tiền đền
        const cap = Math.floor(R / cfg.FINE_RATIO);
        const lo = Math.min(minLoot, cap);
        const intended = lo + rng(Math.min(maxLoot, cap) - lo + 1);

        let amount = 0;
        let jailed = false;
        if (outcome === 'success') {
            amount = intended;
            raw.prepare('UPDATE users SET eira = eira - ? WHERE id = ?').run(amount, victimId);
            raw.prepare('UPDATE users SET eira = eira + ? WHERE id = ?').run(amount, robberId);
        } else {
            const fine = Math.floor(intended * cfg.FINE_RATIO);
            amount = Math.min(R, fine);
            jailed = cfg.JAIL_MS > 0 && amount < fine;
            raw.prepare('UPDATE users SET eira = eira - ? WHERE id = ?').run(amount, robberId);
            raw.prepare('UPDATE users SET eira = eira + ? WHERE id = ?').run(amount, victimId);
        }
        raw.prepare(`INSERT INTO rob_state (user_id, last_attempt) VALUES (?, ?)
            ON CONFLICT(user_id) DO UPDATE SET last_attempt = excluded.last_attempt`)
            .run(robberId, jailed ? now + cfg.JAIL_MS : now);
        raw.prepare(`INSERT INTO rob_pairs (robber_id, victim_id, last_at) VALUES (?, ?, ?)
            ON CONFLICT(robber_id, victim_id) DO UPDATE SET last_at = excluded.last_at`).run(robberId, victimId, now);
        raw.exec('COMMIT');
        return { ok: true, outcome, jailed, amount, intended, robberWallet: getUser(robberId).eira, victimWallet: getUser(victimId).eira };
    } catch (e) {
        try { raw.exec('ROLLBACK'); } catch {}
        throw e;
    }
}

module.exports = { cfg, hasUser, cooldownLeft, pickOutcome, attempt };