// utils/work.js: LÀM VIỆC. Không đụng Discord, chỉ đọc / ghi database. Số liệu và luật ở data/jobs.js.
//
// Mỗi người có một dòng trạng thái: cấp hiện tại (cột `job` giữ chỉ số cấp), số ca đã làm ở cấp này, tổng số ca, tổng lương đã kiếm, giờ làm ca cuối.
// Mỗi ca là một việc NGẪU NHIÊN, khoảng lương phụ thuộc cấp. Lương là tiền nhận từ hệ thống (như khu vườn, chuồng trại).
// Mọi hàm ghi chạy đồng bộ trong MỘT giao dịch nên bấm nhanh hai lần cũng không làm được hai ca trong 5 phút.
const { randomInt } = require('node:crypto');
const { raw, getUser, addEira } = require('./db');
const J = require('../data/jobs');

raw.exec(`
CREATE TABLE IF NOT EXISTS work_state (
    user_id TEXT PRIMARY KEY,
    job     INTEGER NOT NULL DEFAULT 0,
    done    INTEGER NOT NULL DEFAULT 0,
    total   INTEGER NOT NULL DEFAULT 0,
    earned  INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER NOT NULL DEFAULT 0
);
`);

const LAST = J.LEVELS.length - 1;

function withTx(fn) {
    raw.exec('BEGIN');
    try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
}

const readRow = (uid) => {
    const r = raw.prepare('SELECT * FROM work_state WHERE user_id = ?').get(uid) || { user_id: uid, job: 0, done: 0, total: 0, earned: 0, last_at: 0 };
    return { ...r, job: Math.max(0, Math.min(LAST, r.job)) };   // dữ liệu lạ thì kẹp vào thang cấp
};

// Đang trong thời gian nghỉ? (đồng hồ bị chỉnh lùi, last_at > now, thì coi như đã nghỉ đủ để không kẹt vô hạn)
const onCooldown = (r, now) => r.last_at > 0 && r.last_at <= now && now < r.last_at + J.COOLDOWN_MS;

// Tình trạng hiện tại (không ghi gì)
function describe(r, now) {
    const maxed = r.job >= LAST;
    return {
        level: J.LEVELS[r.job], levelIndex: r.job, next: maxed ? null : J.LEVELS[r.job + 1], maxed,
        done: r.done, need: maxed ? null : J.WORKS_PER_LEVEL, remaining: maxed ? null : Math.max(0, J.WORKS_PER_LEVEL - r.done),
        total: r.total, earned: r.earned,
        readyAt: r.last_at ? r.last_at + J.COOLDOWN_MS : 0,
        ready: !onCooldown(r, now),
        waitMs: onCooldown(r, now) ? r.last_at + J.COOLDOWN_MS - now : 0,
    };
}

function getStatus(userId, now = Date.now()) {
    return describe(readRow(userId), now);
}

// Làm một ca: việc ngẫu nhiên, trả lương ngẫu nhiên trong khoảng của cấp. Chưa đủ 5 phút kể từ ca trước thì không làm được (không tốn gì).
// Đủ WORKS_PER_LEVEL ca ở cấp này thì lên cấp (lương cao hơn). Nếu ca số dư vượt mức (dữ liệu cũ), phần dư được giữ lại và có thể lên nhiều cấp một lúc.
// `pick(n)` trả về số nguyên ngẫu nhiên trong [0, n), chỉ để kiểm thử truyền vào hàm cố định.
function work(userId, now = Date.now(), pick = randomInt) {
    return withTx(() => {
        getUser(userId);
        const r = readRow(userId);
        if (onCooldown(r, now)) return { ok: false, reason: 'cooldown', ...describe(r, now) };
        const before = J.LEVELS[r.job];
        const wage = before.min + pick(before.max - before.min + 1);
        const task = J.TASKS[pick(J.TASKS.length)];
        let level = r.job, done = r.done + 1, gained = 0;
        while (level < LAST && done >= J.WORKS_PER_LEVEL) { level += 1; done -= J.WORKS_PER_LEVEL; gained += 1; }
        const total = r.total + 1, earned = r.earned + wage;
        addEira(userId, wage);
        raw.prepare(`INSERT INTO work_state (user_id, job, done, total, earned, last_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET job = excluded.job, done = excluded.done, total = excluded.total,
            earned = excluded.earned, last_at = excluded.last_at`).run(userId, level, done, total, earned, now);
        const after = describe({ ...r, job: level, done, total, earned, last_at: now }, now);
        return { ok: true, wage, task, before, beforeIndex: r.job, promoted: gained > 0, levelsGained: gained, ...after };
    });
}

module.exports = {
    COOLDOWN_MS: J.COOLDOWN_MS, WORKS_PER_LEVEL: J.WORKS_PER_LEVEL, LEVELS: J.LEVELS, TASKS: J.TASKS, TOTAL_TO_TOP: J.TOTAL_TO_TOP,
    getStatus, work,
};