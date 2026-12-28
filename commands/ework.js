// commands/ework.js: LÀM VIỆC. Gõ `ework`.
//   ework        làm một ca (5 phút một lần, không giới hạn số ca). Mỗi ca là một việc NGẪU NHIÊN.
//                Kết quả có nút "Làm việc" để làm tiếp khi hết giờ nghỉ.
//   ework xem    xem cấp, lương và tiến độ lên cấp, không làm ca nào
//   ework ds     danh sách các cấp và lương
// Làm đủ số ca CỐ ĐỊNH của cấp hiện tại thì lên cấp: lương mỗi ca tăng, việc làm vẫn ngẫu nhiên. Luật và số liệu: utils/work.js, data/jobs.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } = require('discord.js');
const W = require('../utils/work');
const M = require('../data/materials');
const { eira, num } = require('../utils/format');

const COLOR = 0xe67e22;
const EPH = MessageFlags.Ephemeral;
const SESSION_MS = 15 * 60_000;
const CD_MIN = Math.round(W.COOLDOWN_MS / 60_000);
const PER = W.WORKS_PER_LEVEL;

const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const bar = (ratio, len = 10) => { const f = Math.max(0, Math.min(len, Math.round(ratio * len))); return '▰'.repeat(f) + '▱'.repeat(len - f); };
const range = (l) => `${num(l.min)} đến ${num(l.max)}`;
const levelLabel = (i) => `Cấp ${i + 1} · ${W.LEVELS[i].name}`;
function fmtWait(ms) {
    const s = Math.max(1, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60), r = s % 60;
    return m ? `${m} phút ${r} giây` : `${r} giây`;
}

// Dòng tiến độ lên cấp: luôn hiện "đã làm / cần làm" và còn bao nhiêu ca nữa
function progressLine(s) {
    if (s.maxed) return `👑 Bạn đã đạt **cấp cao nhất** (${levelLabel(s.levelIndex)}). Đã làm **${num(s.total)}** ca.`;
    return `📈 Lên cấp: ${bar(s.done / s.need)} **${s.done}/${s.need}** ca · còn **${s.remaining}** ca nữa để lên **${levelLabel(s.levelIndex + 1)}** (lương ${range(s.next)}/ca)`;
}

const buttonRow = () => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('wk:again').setLabel('Làm việc').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('wk:ladder').setLabel('Các cấp').setStyle(ButtonStyle.Secondary),
);

// Kết quả của một ca vừa làm
function resultPayload(r) {
    const lines = [`Bạn đã ${r.task.did}.`, `💰 **+${num(r.wage)}** Eira · ${levelLabel(r.beforeIndex)}`];
    if (r.promoted) {
        const more = r.levelsGained > 1 ? ` (lên ${r.levelsGained} cấp một lúc)` : '';
        lines.push('', `🎉 **LÊN CẤP!** Bạn lên **${levelLabel(r.levelIndex)}**${more}, lương mỗi ca ${range(r.before)} → **${range(r.level)}** Eira.`);
    }
    lines.push('', progressLine(r), `⏳ Ca tiếp theo ${ts(r.readyAt)} (cách nhau ${CD_MIN} phút, làm bao nhiêu ca cũng được)`);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle(`${r.task.emoji} ${r.task.title}`).setDescription(lines.join('\n'))
        .setFooter({ text: `Tổng ${num(r.total)} ca · đã kiếm ${num(r.earned)} Eira` });
    return { content: '', embeds: [embed], components: [buttonRow()] };
}

// Hồ sơ (không làm ca nào). `note` là dòng mở đầu tùy chọn, vd lời báo còn đang nghỉ.
function statusPayload(s, note = '') {
    const lines = [];
    if (note) lines.push(note, '');
    lines.push(`Lương mỗi ca: **${range(s.level)}** Eira`, progressLine(s), '');
    lines.push(s.ready
        ? `✅ **Sẵn sàng làm việc!** Gõ \`ework\` hoặc bấm nút bên dưới.`
        : `⏳ Đang nghỉ giữa ca, làm tiếp ${ts(s.readyAt)} (còn ${fmtWait(s.waitMs)}).`);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle(`💼 ${levelLabel(s.levelIndex)}`).setDescription(lines.join('\n'))
        .setFooter({ text: `Tổng ${num(s.total)} ca · đã kiếm ${num(s.earned)} Eira` });
    return { content: '', embeds: [embed], components: [buttonRow()] };
}

function ladderEmbed(s) {
    const lines = W.LEVELS.map((l, i) => {
        const here = i === s.levelIndex ? ` ◀ **bạn đang ở đây** (${s.maxed ? `${num(s.total)} ca` : `${s.done}/${s.need}`})` : '';
        return `\`${String(i + 1).padStart(2, ' ')}\` **${l.name}** · lương ${range(l)}/ca${here}`;
    });
    return new EmbedBuilder().setColor(COLOR).setTitle('💼 Các cấp')
        .setDescription([
            ...lines,
            '',
            `Mỗi cấp cần làm đủ **${PER} ca** để lên cấp, **như nhau cho mọi cấp và mọi người**. Lên cấp chỉ làm **lương mỗi ca tăng**.`,
            `Mỗi ${CD_MIN} phút làm một ca, **không giới hạn số ca**, mỗi ca là một việc ngẫu nhiên. Đi hết thang cần ${num(W.TOTAL_TO_TOP)} ca.`,
        ].join('\n'));
}

function helpEmbed() {
    return new EmbedBuilder().setColor(COLOR).setTitle('💼 Làm việc')
        .setDescription([
            '`ework` · làm một ca nhận lương',
            '`ework xem` · xem cấp, lương, tiến độ lên cấp (không làm ca nào)',
            '`ework ds` · danh sách các cấp và lương',
            '',
            `• Mỗi ${CD_MIN} phút làm được một ca, không giới hạn số ca. Mỗi ca là một **việc ngẫu nhiên**.`,
            `• Làm đủ **${PER} ca** thì lên cấp, số ca này cố định cho mọi cấp và mọi người. Lên cấp chỉ làm **lương mỗi ca tăng**.`,
            '• Mỗi lần làm đều hiện **số ca đã làm / số ca cần** để lên cấp kế tiếp.',
        ].join('\n'));
}

// Phiên nút bấm: "Làm việc" làm ca kế tiếp ngay trên tin nhắn đó, "Các cấp" hiện bảng cấp (chỉ mình bạn thấy)
function startCollector(sent, uid) {
    const collector = sent.createMessageComponentCollector({
        time: SESSION_MS,
        filter: (i) => {
            if (i.user.id === uid) return true;
            i.reply({ content: 'Đây không phải lệnh của bạn nhé! Gõ `ework` để làm việc.', flags: EPH }).catch(() => {});
            return false;
        },
    });
    collector.on('collect', async (i) => {
        try {
            if (i.customId === 'wk:ladder') return await i.reply({ embeds: [ladderEmbed(W.getStatus(uid))], flags: EPH });
            if (i.customId === 'wk:again') {
                const r = W.work(uid);
                if (r.ok) return await i.update(resultPayload(r));
                return await i.reply({ ...statusPayload(r, `⏳ Chưa đủ ${CD_MIN} phút giữa hai ca. Nghỉ thêm **${fmtWait(r.waitMs)}** nhé.`), components: [], flags: EPH });
            }
            return null;
        } catch (e) {
            console.error('[ework] lỗi khi xử lý nút', e);
            const body = { content: 'Có lỗi khi xử lý, thử lại nhé.', flags: EPH };
            if (i.deferred || i.replied) i.followUp(body).catch(() => {}); else i.reply(body).catch(() => {});
            return null;
        }
    });
    collector.on('end', () => { sent.edit({ components: [] }).catch(() => {}); });
}

module.exports = {
    name: 'work',
    aliases: ['lamviec'],
    description: 'Làm việc 5 phút một ca (việc ngẫu nhiên), làm đủ số ca thì lên cấp, lương cao hơn',
    async run(msg, args) {
        const uid = msg.author.id;
        const sub = M.norm(args[0]);
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (sub === 'ds' || sub === 'danhsach' || sub === 'cap') return msg.reply({ embeds: [ladderEmbed(W.getStatus(uid))] });
        if (sub === 'xem' || sub === 'info') {
            const sent = await msg.reply(statusPayload(W.getStatus(uid)));
            startCollector(sent, uid);
            return sent;
        }
        if (sub) return msg.reply('Lệnh con không đúng. Gõ `ework help` để xem hướng dẫn.');
        const r = W.work(uid);
        const payload = r.ok ? resultPayload(r) : statusPayload(r, `⏳ Bạn vừa làm xong một ca. Nghỉ thêm **${fmtWait(r.waitMs)}** nhé (cách nhau ${CD_MIN} phút).`);
        const sent = await msg.reply(payload);
        startCollector(sent, uid);
        return sent;
    },
};