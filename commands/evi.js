const { EmbedBuilder } = require('discord.js');
const { getUser } = require('../utils/db');
const bank = require('../utils/bank');
const { eira, num } = require('../utils/format');

module.exports = {
    name: 'vi',
    aliases: ['tui', 'bal', 'so', 'cash'],
    description: 'Xem số dư Eira (ví và két sắt)',
    async run(msg) {
        const u = getUser(msg.author.id);
        const b = bank.getBank(msg.author.id);   // két sắt
        const embed = new EmbedBuilder()
            .setColor(0x57f287)
            .setTitle(`Ví của ${msg.author.username}`)
            .setDescription(`Số dư: **${eira(u.eira)}**\n🏦 Két sắt: **${eira(b.balance)}** / ${num(b.capacity)}`);
        return msg.reply({ embeds: [embed] });
    },
};