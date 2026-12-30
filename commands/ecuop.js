// commands/ecuop.js: ăn cướp. Gõ `ecuop @người` (hoặc `erob @người`) để cướp tiền trong VÍ của người đó.
// Tiền trong két sắt (ebank / erut) không cướp được. Luật, tỉ lệ, thời gian chờ nằm ở utils/rob.js.
const { EmbedBuilder } = require('discord.js');
const rob = require('../utils/rob');
const { eira, num } = require('../utils/format');

function fmtWait(ms) {
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h > 0) return `${h} giờ ${m} phút`;
    if (m > 0) return `${m} phút ${sec} giây`;
    return `${sec} giây`;
}

function helpEmbed(id) {
    const c = rob.cfg;
    const left = rob.cooldownLeft(id);
    return new EmbedBuilder().setColor(0xc0392b).setTitle('🥷 Ăn cướp')
        .setDescription([
            '**Cách dùng:** `ecuop @người` (hoặc `erob @người`)',
            '',
            `Mỗi lần ra tay có ${c.W_SUCCESS}% **thành công** (cướp ngẫu nhiên ${c.LOOT_MIN_PCT}–${c.LOOT_MAX_PCT}% số tiền trong ví), ` +
                `${100 - c.W_SUCCESS}% **bị bắt** (đền cho nạn nhân ${Math.round(c.FINE_RATIO * 100)}% số tiền định cướp).`,
            '',
            '🏦 Chỉ cướp được tiền trong **ví**. Tiền gửi trong **két sắt** (`ebank`) thì không ai đụng tới được.',
            `• Mỗi lần ra tay cách nhau ${Math.round(c.COOLDOWN_MS / 60000)} phút.`,
            ...(c.JAIL_MS > 0 ? [`• Bị bắt mà không đủ tiền đền thì bị giam thêm ${fmtWait(c.JAIL_MS)}.`] : []),
            `• Không nhắm lại cùng một người trong ${Math.round(c.SAME_TARGET_MS / 60000)} phút.`,
            `• Ví nạn nhân cần ít nhất ${num(c.MIN_VICTIM)} Eira.`,
            `• Ví của bạn cần ít nhất ${num(c.MIN_ROBBER)} Eira. Số tiền cướp được tối đa gấp ${1 / c.FINE_RATIO} lần số đang có trong ví.`,
            '',
            left > 0 ? `⏳ Bạn có thể ra tay lần nữa sau **${fmtWait(left)}**.` : '✅ Bạn đang sẵn sàng ra tay.',
        ].join('\n'));
}

module.exports = {
    name: 'cuop',
    aliases: ['rob'],
    description: 'Ăn cướp tiền trong ví của người khác (tiền trong két sắt thì không cướp được)',
    async run(msg) {
        const id = msg.author.id;
        const target = msg.mentions?.users?.first();
        if (!target) return msg.reply({ embeds: [helpEmbed(id)] });
        if (target.bot) return msg.reply('Bot không có ví để cướp 🤖');

        const vid = target.id;
        const r = rob.attempt(id, vid);
        if (!r.ok) {
            switch (r.reason) {
                case 'self': return msg.reply('Bạn không thể tự cướp chính mình 😅');
                case 'novictim': return msg.reply('Người này chưa có hồ sơ (chưa dùng bot lần nào), không có gì để cướp.');
                case 'cooldown': return msg.reply(`⏳ Bạn vừa ra tay, phải nấp một lúc đã. Chờ **${fmtWait(r.wait)}** nữa.`);
                case 'same': return msg.reply(`👀 Bạn vừa nhắm <@${vid}> rồi, đợi **${fmtWait(r.wait)}** nữa hoặc chọn người khác.`);
                case 'victim_poor': return msg.reply(`<@${vid}> không có mấy tiền trong ví, không đáng để cướp. (Tiền trong két sắt thì không cướp được.)`);
                case 'robber_poor': return msg.reply(`Ví của bạn cần ít nhất **${num(rob.cfg.MIN_ROBBER)}** Eira mới được ra tay (để có tiền đền nếu bị bắt).`);
                default: return msg.reply('Không ra tay được lúc này, thử lại nhé.');
            }
        }

        const opts = { allowedMentions: { users: [vid], repliedUser: false } };   // báo cho nạn nhân biết
        if (r.outcome === 'success') {
            return msg.reply({
                content: `🥷 **Thành công!** Bạn cướp được **${num(r.amount)}** Eira từ <@${vid}>!\n💰 Ví của bạn: ${eira(r.robberWallet)}`,
                ...opts,
            });
        }
        return msg.reply({
            content: `🚔 **Bị bắt quả tang!** Bạn đền **${num(r.amount)}** Eira cho <@${vid}>.${r.jailed ? `\n⛓️ Không đủ tiền đền nên bị giam thêm **${fmtWait(rob.cfg.JAIL_MS)}**.` : ''}\n💰 Ví của bạn: ${eira(r.robberWallet)}`,
            ...opts,
        });
    },
};