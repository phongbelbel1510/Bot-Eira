// utils/fundui.js: GIAO DIỆN DỰ ÁN DO BOT CHẠY, dùng chung cho `ecp` (mục "Dự án do bot chạy") và lối tắt `equy`.
// Luật và bộ máy giá nằm ở utils/botfunds.js, số liệu ở data/botfunds.js, ảnh biểu đồ ở utils/chart.js.
// Các customId của phần này bắt đầu bằng `qu:` để phiên làm việc của `ecp` phân biệt với dự án của người chơi (`cp:`).
const {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
    StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const B = require('./botfunds');
const D = require('../data/botfunds');
const { eira, num } = require('./format');
const { renderChart } = require('./chart');

const COLOR = 0x16a085;
const EPH = MessageFlags.Ephemeral;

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
        case 'fund': return 'Không có dự án này. Gõ `ecp` rồi chọn mục **Dự án do bot chạy** để xem danh sách.';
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
const sellText = (r) => `${r.pl >= 0 ? '<a:eira_coin:1574962469946925106>' : '📉'} Đã bán **${num(r.n)}** cổ phần ${r.def.emoji} **${r.def.name}** giá ${num(r.price)}/cp = ${eira(r.gross)}, ` +
    `trừ phí ${num(r.fee)}, nhận **${num(r.net)}** Eira. ${r.pl >= 0 ? 'Lãi' : 'Lỗ'} **${num(Math.abs(r.pl))}** so với giá vốn.` +
    (r.left ? ` Còn ${num(r.left)} cổ phần.` : '');

function holdingLine(f) {
    const h = f.holding;
    if (!h.shares) return 'Bạn chưa nắm cổ phần';
    return `Bạn giữ **${num(h.shares)}** cp · trị giá ${num(h.value)} · ${arrow(h.pl)} ${pct(h.pl)} (${signed(h.plAmount)})`;
}

// ---------- danh sách (mục "Dự án do bot chạy" của `ecp`) ----------
// Trả về { embed, options }: embed của bảng và danh sách lựa chọn cho menu chọn dự án
function botBoard(uid, now = Date.now()) {
    const funds = B.listFunds(uid, now);
    const blocks = funds.map((f, i) => [
        `${f.def.emoji} **B${i + 1} · ${f.def.name}** · rủi ro ${f.def.risk}`,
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
    const options = funds.map((f, i) => ({
        label: cut(`B${i + 1} · ${f.def.name}`, 100),
        description: cut(`${num(f.price)} ${arrow(f.change24)} ${pct(f.change24)} · rủi ro ${f.def.risk}`, 100),
        value: f.def.key,
        emoji: { name: f.def.emoji },
    }));
    return { embed, options };
}

// ---------- màn hình một dự án ----------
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
    const buy = kind === 'buy';
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(`${buy ? 'Mua' : 'Bán'} ${f.def.name}`, 45)).addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('shares')
                .setLabel(buy ? `Số cổ phần (giá khoảng ${num(f.buyPrice)}/cp)` : 'Số cổ phần (bỏ trống = bán hết)')
                .setStyle(TextInputStyle.Short).setRequired(buy).setMaxLength(7)
                .setPlaceholder(buy ? `Tối đa ${num(f.maxHoldShares)} cổ phần` : `Bạn đang giữ ${num(f.holding.shares)} cổ phần`),
        ),
    );
}

// Bấm Mua / Bán: mở hộp thoại nhập số cổ phần, xử lý, làm mới màn hình và báo kết quả riêng cho người bấm
async function handleOrder(i, kind, key, uid) {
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

// Phần mô tả dự án bot trong `ecp help`
function helpLines() {
    return [
        '**Dự án do bot chạy** (mục thứ hai của `ecp`, hoặc `ecp b1` … `ecp b4`)',
        ...D.FUNDS.map((f, i) => `${f.emoji} **B${i + 1} · ${f.name}** · rủi ro ${f.risk}`),
        `• Mua bán thẳng với bot ở giá hiện tại, phí ${D.BUY_FEE_PCT}% mỗi chiều (bị đốt), tối đa ${num(D.MAX_PER_USER)} Eira cổ phần mỗi dự án.`,
        '• Giá dao động theo từng giờ và thỉnh thoảng có tin tức, **có thể lỗ**. Lãi kỳ vọng thấp hơn dự án của người chơi.',
        '• Giá **không liên quan** tới cửa hàng, doanh thu bán hàng hay tiền người chơi thua cờ bạc.',
    ];
}

module.exports = { EPH, pct, arrow, signed, ts, cut, parseField, errorText, buyText, sellText, holdingLine, botBoard, fundPayload, orderModal, handleOrder, helpLines };