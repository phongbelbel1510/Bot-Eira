// commands/eadminsua.js: chủ bot chỉnh tiền / cấp cần câu của một người chơi (eadminsua @người ...)
// Chỉ OWNER_ID gõ được, người khác gõ thì bot im lặng (giống ebackup).
const crypto = require('node:crypto');
let fileCfg = {};
try { fileCfg = require('../config.json'); } catch {}
const OWNER_ID = process.env.OWNER_ID || fileCfg.ownerId;

const { raw, getUser, setRodLevel } = require('../utils/db');
const rods = require('../data/rods');
const { eira, num } = require('../utils/format');

// "50000", "50.000", "50k", "2m", "1b" -> số nguyên (null nếu sai)
function parseAmount(s) {
    const m = String(s || '').toLowerCase().replace(/[.,_]/g, '').match(/^(\d+)(k|m|b)?$/);
    if (!m) return null;
    const n = Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1);
    return Number.isSafeInteger(n) ? n : null;
}

const USAGE = [
    '**eadminsua @người** (chỉ chủ bot)',
    '`them <số>`: cộng Eira vào ví (vd `them 50k`)',
    '`tru <số>`: trừ Eira (thấp nhất về 0)',
    '`dat <số>`: đặt ví đúng bằng số này',
    '`random <min> <max>`: cộng Eira ngẫu nhiên trong khoảng',
    '`can <cấp>`: đặt cấp cần câu (0-' + rods.MAX_LEVEL + ')',
    '`can random`: đặt cấp cần câu ngẫu nhiên',
].join('\n');

module.exports = {
    name: 'adminsua',
    description: 'Chủ bot chỉnh tiền và cấp cần câu của người chơi',
    async run(msg, args) {
        if (!OWNER_ID || msg.author.id !== OWNER_ID) return;   // người khác gõ thì im lặng

        const target = msg.mentions?.users?.first();
        const reply = (content) => msg.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
        if (!target) return reply(USAGE);
        if (target.bot) return reply('Bot không có hồ sơ để chỉnh 🤖');

        const id = target.id;
        const rest = args.filter((a) => !/^<@!?\d+>$/.test(a));
        const sub = (rest[0] || '').toLowerCase();
        const before = getUser(id);

        const setWallet = (v) => raw.prepare('UPDATE users SET eira = ? WHERE id = ?').run(v, id);
        let note = '';

        if (!sub) {
            return reply(`<@${id}>: ví ${eira(before.eira)} | ${rods.rodLabel(before.rod_level)} cấp ${before.rod_level}\n\n${USAGE}`);
        }

        if (sub === 'them' || sub === 'tru' || sub === 'dat') {
            const n = parseAmount(rest[1]);
            if (n === null || (sub !== 'dat' && n <= 0)) return reply('Số tiền không hợp lệ. Ví dụ: `eadminsua @người them 50000`');
            const next = sub === 'them' ? before.eira + n : sub === 'tru' ? Math.max(0, before.eira - n) : n;
            if (!Number.isSafeInteger(next)) return reply('Số tiền quá lớn.');
            setWallet(next);
            note = `<a:eira_coin:1574962469946925106> Ví: ${eira(before.eira)} → ${eira(next)}`;
        } else if (sub === 'random') {
            const a = parseAmount(rest[1]);
            const b = parseAmount(rest[2]);
            if (a === null || b === null || a > b || a < 1) return reply('Dùng: `eadminsua @người random <min> <max>` (vd `random 1k 50k`)');
            const n = crypto.randomInt(a, b + 1);
            setWallet(before.eira + n);
            note = `🎲 Cộng ngẫu nhiên **${num(n)}** Eira\n<a:eira_coin:1574962469946925106> Ví: ${eira(before.eira)} → ${eira(before.eira + n)}`;
        } else if (sub === 'can') {
            const arg = (rest[1] || '').toLowerCase();
            let lv;
            if (arg === 'random' || arg === 'ngaunhien') lv = crypto.randomInt(0, rods.MAX_LEVEL + 1);
            else if (/^\d+$/.test(arg)) lv = Number(arg);
            else return reply(`Dùng: \`eadminsua @người can <0-${rods.MAX_LEVEL}>\` hoặc \`can random\``);
            if (lv > rods.MAX_LEVEL) return reply(`Cấp tối đa là ${rods.MAX_LEVEL}.`);
            setRodLevel(id, lv);
            note = `🎣 Cần câu: ${rods.rodLabel(before.rod_level)} cấp ${before.rod_level} → ${rods.rodLabel(lv)} cấp ${lv}${arg === 'random' || arg === 'ngaunhien' ? ' (ngẫu nhiên)' : ''}`;
        } else {
            return reply(USAGE);
        }

        return reply(`✅ Đã chỉnh <@${id}>\n${note}`);
    },
};