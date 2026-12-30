// commands/erut.js: rút tiền từ két sắt về ví. Gửi tiền bằng `ebank`.
//   erut 5000 | erut 5k | erut 1.5m | erut half | erut all (rút hết)
const { getUser } = require('../utils/db');
const bank = require('../utils/bank');
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const pct = (b) => (b.capacity ? Math.floor((b.balance / b.capacity) * 100) : 0);

module.exports = {
    name: 'rut',
    description: 'Rút tiền từ két sắt về ví',
    async run(msg, args) {
        const id = msg.author.id;
        const b = bank.getBank(id);
        if (!args.length) {
            return msg.reply(`🏦 Két sắt đang có **${num(b.balance)}** Eira. Rút: \`erut <số|half|all>\` (VD: \`erut 50000\`, \`erut 5k\`, \`erut all\`).`);
        }
        if (b.balance <= 0) return msg.reply('🏦 Két sắt đang trống, không có gì để rút. Gửi tiền bằng `ebank <số>`.');

        const { bet: amount } = parseBet(args[0], b.balance);   // all / half tính theo số tiền trong két
        if (!Number.isSafeInteger(amount)) return msg.reply('Số tiền không hợp lệ. VD: `erut 50000`, `erut 5k`, `erut half`, `erut all`.');
        if (amount < 1) return msg.reply('Số tiền phải lớn hơn 0.');
        if (amount > b.balance) return msg.reply(`Két sắt chỉ có **${num(b.balance)}** Eira, không đủ để rút ${num(amount)}. Gõ \`erut all\` để rút hết.`);

        const r = bank.withdraw(id, amount);
        if (!r.ok) return msg.reply('Không rút được, thử lại nhé.');
        return msg.reply(`<a:eira_coin:1574962469946925106> Đã rút **${num(r.amount)}** Eira từ két sắt về ví.\n🏦 Két sắt: **${num(r.bank.balance)}** / ${num(r.bank.capacity)} (${pct(r.bank)}%) · <a:eira_coin:1574962469946925106> Ví: ${eira(r.wallet)}`);
    },
};