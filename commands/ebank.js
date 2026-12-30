// commands/ebank.js: két sắt. Gửi tiền từ ví vào két (tiền trong két không bị trộm). Rút tiền bằng `erut`.
//   ebank                xem két sắt
//   ebank 5000 | ebank 5k | ebank 1.5m | ebank half | ebank all    gửi tiền
// Sức chứa, gửi / rút nằm ở utils/bank.js.
const { EmbedBuilder } = require('discord.js');
const { getUser } = require('../utils/db');
const bank = require('../utils/bank');
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const bar = (ratio, n = 12) => { const k = Math.min(n, Math.round(ratio * n)); return '▰'.repeat(k) + '▱'.repeat(n - k); };
const pct = (b) => (b.capacity ? Math.floor((b.balance / b.capacity) * 100) : 0);
const statusLine = (b, wallet) => `🏦 Két sắt: **${num(b.balance)}** / ${num(b.capacity)} (${pct(b)}%) · <a:eira_coin:1574962469946925106> Ví: ${eira(wallet)}`;

module.exports = {
    name: 'bank',
    aliases: ['ketsat', 'gui'],
    description: 'Két sắt: gửi tiền vào để không bị trộm (rút bằng erut)',
    async run(msg, args) {
        const id = msg.author.id;
        const u = getUser(id);
        const b = bank.getBank(id);

        // ebank -> xem két
        if (!args.length) {
            const embed = new EmbedBuilder().setColor(0x3498db).setTitle(`🏦 Két sắt của ${msg.author.username}`)
                .setDescription([
                    `🏦 Trong két: **${eira(b.balance)}**`,
                    `${bar(b.balance / b.capacity)} ${num(b.balance)} / ${num(b.capacity)} (${pct(b)}%)`,
                    `Còn chứa thêm được: **${num(b.free)}** Eira`,
                    `<a:eira_coin:1574962469946925106> Trong ví: ${eira(u.eira)}`,
                    '',
                    'Tiền trong két sắt **không bị trộm**, chỉ tiền trong ví mới có thể mất.',
                    'Gửi: `ebank <số|half|all>` (VD: `ebank 50000`, `ebank 5k`, `ebank all`)',
                    'Rút: `erut <số|half|all>` (VD: `erut all` rút hết)',
                ].join('\n'));
            return msg.reply({ embeds: [embed] });
        }

        let { bet: amount, special } = parseBet(args[0], u.eira);
        if (!Number.isSafeInteger(amount)) return msg.reply('Số tiền không hợp lệ. VD: `ebank 50000`, `ebank 5k`, `ebank half`, `ebank all`.');
        if (b.free <= 0) return msg.reply(`🏦 Két sắt đã đầy (${num(b.balance)} / ${num(b.capacity)}), không gửi thêm được.`);
        if (u.eira <= 0) return msg.reply('Ví của bạn không còn Eira để gửi.');

        let note = '';
        if (special && amount > b.free) { amount = b.free; note = `\nKét chỉ còn chứa được ${num(b.free)} Eira nên mình chỉ gửi ${num(b.free)}.`; }
        if (amount < 1) return msg.reply('Số tiền phải lớn hơn 0.');
        if (amount > u.eira) return msg.reply(`Bạn chỉ có ${eira(u.eira)} trong ví, không đủ để gửi ${num(amount)}.`);
        if (amount > b.free) return msg.reply(`Két sắt chỉ còn chứa được **${num(b.free)}** Eira (đang ${num(b.balance)} / ${num(b.capacity)}). Gửi tối đa ${num(b.free)}, hoặc gõ \`ebank all\`.`);

        const r = bank.deposit(id, amount);
        if (!r.ok) return msg.reply('Không gửi được, thử lại nhé.');
        return msg.reply(`🏦 Đã gửi **${num(r.amount)}** Eira vào két sắt, tiền này không bị trộm.${note}\n${statusLine(r.bank, r.wallet)}`);
    },
};