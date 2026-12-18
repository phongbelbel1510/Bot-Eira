// commands/equy.js: DỰ ÁN DO BOT CHẠY. Gõ `equy` (hoặc `eduanbot`).
//   equy                       danh sách các dự án bot chạy (giá, biến động, cổ phần của bạn) + menu chọn dự án
//   equy <dự án>               màn hình một dự án: biểu đồ giá 5 ngày, tin tức, nút Mua / Bán
//   equy mua <dự án> <số>      mua cổ phần ở giá hiện tại
//   equy ban <dự án> [số]      bán cổ phần (bỏ trống số = bán hết)
// <dự án> là số 1 đến 4 hoặc tên gõ không dấu (vd `haiau`). Luật và bộ máy giá nằm ở utils/botfunds.js, số liệu ở data/botfunds.js.
//
// Giá các dự án này chạy theo bộ máy mô phỏng, KHÔNG liên quan tới cửa hàng, doanh thu bán hàng hay tiền người chơi thua cờ bạc.
const {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
    StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const B = require('../utils/botfunds');
const D = require('../data/botfunds');
const M = require('../data/materials');
const { eira, num } = require('../utils/format');
const { renderChart } = require('../utils/chart');

const COLOR = 0x16a085;
const EPH = MessageFlags.Ephemeral;
const SESSION_MS = 5 * 60_000;

const pct = (x) => `${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%`;
const arrow = (c) => (c > 0.0005 ? '▲' : c < -0.0005 ? '▼' : '▬');
const signed = (n) => `${n >= 0 ? '+' : '−'}${num(Math.abs(n))}`;
const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
function parseField(v) {
    const t = String(v ?? '').replace(/[.,\s]/g, '');
    if (!t) return null;
    return /^\d+$/.test(t) ? Number(t) : NaN;
}

// ---------- câu chữ ----------
function errorText(r) {
    switch (r.reason) {
        case 'fund': return 'Không có dự án này. Gõ `equy` để xem danh sách.';
        case 'qty': return 'Số cổ phần phải là số nguyên từ 1 trở lên.';
        case 'cap': return r.max > 0
            ? `Mỗi người chỉ được nắm tối đa **${num(r.limit)}** Eira cổ phần một dự án, bạn mua thêm được tối đa **${num(r.max)}** cổ phần.`
            : `Bạn đã nắm tối đa **${num(r.limit)}** Eira cổ phần ở dự án này.`;
        case 'capacity': return r.room > 0 ? `Dự án chỉ còn nhận thêm được **${num(r.room)}** cổ phần.` : 'Dự án đã nhận đủ vốn, chưa nhận thêm cổ phần.';
        case 'money': return `Bạn cần **${num(r.cost)}** Eira (đã gồm phí).`;
        case 'noshares': return 'Bạn chưa có cổ phần nào ở dự án này.';
        case 'toomany': return `Bạn chỉ đang giữ **${num(r.held)}** cổ phần.`;
        default: return 'Không thực hiện được.';
    }
}
const buyText = (r) => `✅ Đã mua **${num(r.n)}** cổ phần ${r.def.emoji} **${r.def.name}** giá ${num(r.price)}/cp = ${eira(r.cost)} + phí ${num(r.fee)}. ` +
    `Bạn đang giữ ${num(r.held)} cổ phần.\n⚠️ Giá có thể giảm, và mua rồi bán liền tay sẽ lỗ vì phí ${D.BUY_FEE_PCT}% mỗi chiều.`;
const sellText = (r) => `${r.pl >= 0 ? '💰' : '📉'} Đã bán **${num(r.n)}** cổ phần ${r.def.emoji} **${r.def.name}** giá ${num(r.price)}/cp = ${eira(r.gross)}, ` +
    `trừ phí ${num(r.fee)}, nhận **${num(r.net)}** Eira. ${r.pl >= 0 ? 'Lãi' : 'Lỗ'} **${num(Math.abs(r.pl))}** so với giá vốn.` +
    (r.left ? ` Còn ${num(r.left)} cổ phần.` : '');

function holdingLine(f) {
    const h = f.holding;
    if (!h.shares) return 'Bạn chưa nắm cổ phần';
    return `Bạn giữ **${num(h.shares)}** cp · trị giá ${num(h.value)} · ${arrow(h.pl)} ${pct(h.pl)} (${signed(h.plAmount)})`;
}

// ---------- danh sách ----------
function listPayload(uid, now = Date.now()) {
    const funds = B.listFunds(uid, now);
    const blocks = funds.map((f) => [
        `${f.def.emoji} **${f.def.name}** · rủi ro ${f.def.risk}`,
        `Giá **${num(f.price)}** ${arrow(f.change24)} ${pct(f.change24)} (24 giờ) · 5 ngày ${arrow(f.change5)} ${pct(f.change5)}`,
        `└ ${holdingLine(f)}`,
        f.news ? `📰 ${f.news.text} ${ts(f.news.at)}` : '',
    ].filter(Boolean).join('\n'));
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('💼 Dự án do bot chạy')
        .setDescription([
            'Giá cổ phần dao động theo kết quả hoạt động của từng dự án: **có thể tăng, cũng có thể giảm và bạn có thể lỗ**. Lãi kỳ vọng thấp hơn dự án của người chơi.',
            '',
            blocks.join('\n\n'),
        ].join('\n'))
        .setFooter({ text: `Phí mua và bán ${D.BUY_FEE_PCT}% mỗi chiều · tối đa ${num(D.MAX_PER_USER)} Eira cổ phần mỗi dự án · không liên quan tới cửa hàng hay cờ bạc` });
    const menu = new StringSelectMenuBuilder().setCustomId('qu:sel').setPlaceholder('Chọn dự án để xem biểu đồ…').addOptions(funds.map((f) => ({
        label: cut(f.def.name, 100),
        description: cut(`${num(f.price)} ${arrow(f.change24)} ${pct(f.change24)} · rủi ro ${f.def.risk}`, 100),
        value: f.def.key,
        emoji: { name: f.def.emoji },
    })));
    const refresh = new ButtonBuilder().setCustomId('qu:rl').setLabel('Làm mới').setStyle(ButtonStyle.Secondary);
    return { payload: { content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(refresh)], files: [] } };
}

// ---------- một dự án ----------
function fundPayload(uid, key, { fresh = false } = {}) {
    const d = B.chartData(key, uid);
    if (!d) return { error: errorText({ reason: 'fund' }) };
    const f = d.info, def = d.fund;
    const keys = D.FUNDS.map((x) => x.key);
    const at = keys.indexOf(key);
    const prev = keys[(at - 1 + keys.length) % keys.length], next = keys[(at + 1) % keys.length];
    const name = `chart-${key}-${Math.floor(Date.now() / 1000)}.png`;
    const lines = [
        `**Giá ${num(f.price)}** ${arrow(f.change24)} ${pct(f.change24)} (24 giờ) · 5 ngày ${arrow(f.change5)} ${pct(f.change5)} · rủi ro ${def.risk}`,
        def.desc,
    ];
    if (f.news) lines.push(`📰 **Tin mới nhất:** ${f.news.text} (${f.news.up ? '+' : '−'}${pct(f.news.pct)}) ${ts(f.news.at)}`);
    lines.push('', holdingLine(f));
    if (f.holding.shares) lines.push(`Giá vốn ${num(f.holding.cost)} Eira · bán ngay nhận khoảng ${num(f.holding.value - Math.max(1, Math.floor((f.holding.value * D.SELL_FEE_PCT) / 100)))} Eira sau phí`);
    lines.push(f.maxHoldShares > 0
        ? `Mua thêm được tối đa **${num(f.maxHoldShares)}** cổ phần (giới hạn mỗi người ${num(D.MAX_PER_USER)} Eira).`
        : `Bạn đã nắm tối đa ${num(D.MAX_PER_USER)} Eira cổ phần ở dự án này.`);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle(`${def.emoji} ${def.name}`).setDescription(lines.join('\n'))
        .setImage(`attachment://${name}`)
        .setFooter({ text: `Phí ${D.BUY_FEE_PCT}% mỗi chiều · giá đổi theo từng giờ · biểu đồ giữ 60 giây, bấm Làm mới để vẽ lại` });
    const btn = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
    const rows = [
        new ActionRowBuilder().addComponents(
            btn(`qu:go:${prev}`, '◀'), btn(`qu:buy:${key}`, 'Mua', ButtonStyle.Success, f.maxHoldShares === 0), btn(`qu:sell:${key}`, 'Bán', ButtonStyle.Danger, f.holding.shares === 0),
            btn(`qu:go:${next}`, '▶'), btn('qu:back', 'Về danh sách'),
        ),
        new ActionRowBuilder().addComponents(
            btn(`qu:all:${key}`, f.holding.shares ? `Bán hết (${num(f.holding.shares)})` : 'Bán hết', ButtonStyle.Danger, f.holding.shares === 0), btn(`qu:rf:${key}`, 'Làm mới'),
        ),
    ];
    return { d, payload: { content: '', embeds: [embed], components: rows, files: [new AttachmentBuilder(renderChart(d, { fresh }), { name })] } };
}

function orderModal(kind, f, modalId) {
    const def = f.def;
    const buy = kind === 'buy';
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(`${buy ? 'Mua' : 'Bán'} ${def.name}`, 45)).addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('shares')
                .setLabel(buy ? `Số cổ phần (giá khoảng ${num(f.buyPrice)}/cp)` : 'Số cổ phần (bỏ trống = bán hết)')
                .setStyle(TextInputStyle.Short).setRequired(buy).setMaxLength(7)
                .setPlaceholder(buy ? `Tối đa ${num(f.maxHoldShares)} cổ phần` : `Bạn đang giữ ${num(f.holding.shares)} cổ phần`),
        ),
    );
}

function helpEmbed() {
    return new EmbedBuilder().setColor(COLOR).setTitle('💼 Dự án do bot chạy')
        .setDescription([
            'Các dự án này do bot điều hành. Bạn mua cổ phần trực tiếp từ bot ở giá hiện tại và bán lại bất cứ lúc nào.',
            '',
            ...D.FUNDS.map((f) => `${f.emoji} **${f.name}** · rủi ro ${f.risk}\n└ ${f.desc}`),
            '',
            `• Giá cổ phần dao động theo từng giờ, thỉnh thoảng có tin tức làm giá nhảy. **Có thể lỗ.** Lãi kỳ vọng thấp hơn dự án của người chơi.`,
            `• Phí mua và phí bán ${D.BUY_FEE_PCT}% mỗi chiều (bị đốt), nên mua rồi bán liền tay sẽ lỗ.`,
            `• Mỗi người tối đa ${num(D.MAX_PER_USER)} Eira cổ phần mỗi dự án.`,
            '• Giá **không liên quan** tới cửa hàng, doanh thu bán hàng hay tiền người chơi thua cờ bạc.',
            '',
            '`equy` · `equy <dự án>` · `equy mua <dự án> <số>` · `equy ban <dự án> [số]`',
        ].join('\n'));
}

// ---------- phiên làm việc có nút bấm ----------
async function startSession(msg, firstKey) {
    const uid = msg.author.id;
    let init;
    if (firstKey) { init = fundPayload(uid, firstKey); if (init.error) return msg.reply(init.error); }
    else init = listPayload(uid);
    const sent = await msg.reply(init.payload);
    const collector = sent.createMessageComponentCollector({
        time: SESSION_MS,
        filter: (i) => {
            if (i.user.id === uid) return true;
            i.reply({ content: 'Đây không phải lệnh của bạn nhé! Gõ `equy` để có bảng riêng.', flags: EPH }).catch(() => {});
            return false;
        },
    });
    const show = (i, built) => i.update({ ...built.payload, attachments: [] });
    const showFund = async (i, key, opts) => {
        const p = fundPayload(uid, key, opts);
        if (p.error) return i.reply({ content: p.error, flags: EPH });
        return show(i, p);
    };

    async function handleOrder(i, kind, key) {
        const f = B.getFund(key, uid);
        if (!f) return i.reply({ content: errorText({ reason: 'fund' }), flags: EPH });
        const modalId = `qu:m:${kind}:${key}:${i.id}`;
        await i.showModal(orderModal(kind, f, modalId));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const n = parseField(m.fields.getTextInputValue('shares'));
        await m.deferUpdate();
        if (Number.isNaN(n) || (kind === 'buy' && n === null)) return m.followUp({ content: errorText({ reason: 'qty' }), flags: EPH });
        const r = kind === 'buy' ? B.buyShares(uid, key, n) : B.sellShares(uid, key, n);
        const np = fundPayload(uid, key, { fresh: true });
        if (!np.error) await m.editReply({ ...np.payload, attachments: [] }).catch(() => {});
        return m.followUp({ content: r.ok ? (kind === 'buy' ? buyText(r) : sellText(r)) : errorText(r), flags: EPH });
    }

    collector.on('collect', async (i) => {
        try {
            const [, action, arg] = i.customId.split(':');
            if (action === 'sel') return await showFund(i, i.values[0]);
            if (action === 'rl' || action === 'back') return await show(i, listPayload(uid));
            if (action === 'go') return await showFund(i, arg);
            if (action === 'rf') return await showFund(i, arg, { fresh: true });
            if (action === 'all') {
                const r = B.sellShares(uid, arg, null);
                const p = fundPayload(uid, arg, { fresh: true });
                await show(i, p.error ? listPayload(uid) : p);
                return await i.followUp({ content: r.ok ? sellText(r) : errorText(r), flags: EPH });
            }
            if (action === 'buy' || action === 'sell') return await handleOrder(i, action, arg);
            return null;
        } catch (e) {
            console.error('[equy] lỗi khi xử lý nút', e);
            const body = { content: 'Có lỗi khi xử lý, thử lại nhé.', flags: EPH };
            if (i.deferred || i.replied) i.followUp(body).catch(() => {}); else i.reply(body).catch(() => {});
            return null;
        }
    });
    collector.on('end', () => { sent.edit({ components: [] }).catch(() => {}); });
    return sent;
}

module.exports = {
    name: 'quy',
    aliases: ['duanbot'],
    description: 'Dự án do bot chạy: mua bán cổ phần, giá lên xuống theo kết quả hoạt động, có thể lỗ',
    async run(msg, args) {
        const sub = M.norm(args[0]);
        if (!sub) return startSession(msg);
        const uid = msg.author.id;
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (sub === 'mua' || sub === 'ban') {
            const def = B.findFund(args[1]);
            if (!def) return msg.reply(`${errorText({ reason: 'fund' })}\nCách dùng: \`equy ${sub} <dự án> ${sub === 'mua' ? '<số>' : '[số]'}\` (dự án: ${D.FUNDS.map((f) => `\`${f.key}\``).join(', ')}).`);
            const n = args[2] === undefined ? null : parseField(args[2]);
            if (Number.isNaN(n) || (sub === 'mua' && n === null)) return msg.reply(errorText({ reason: 'qty' }));
            const r = sub === 'mua' ? B.buyShares(uid, def.key, n) : B.sellShares(uid, def.key, n);
            return msg.reply(r.ok ? (sub === 'mua' ? buyText(r) : sellText(r)) : errorText(r));
        }
        const def = B.findFund(args.join(''));
        if (!def) return msg.reply('Không có dự án này. Gõ `equy` để xem danh sách hoặc `equy help` để xem hướng dẫn.');
        return startSession(msg, def.key);
    },
};