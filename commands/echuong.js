// commands/echuong.js: CHUỒNG TRẠI. Gõ `echuong` (hoặc `enuoi`).
//   echuong                  xem chuồng + các nút: Thu hoạch / Bán / Mua vật nuôi / Mở rộng chuồng / Làm mới
//   Mua vật nuôi             hiện danh sách con vật, chọn một loài thì hiện ô nhập số lượng muốn mua
//   echuong mua <loài> [số]  mua nhanh bằng lệnh gõ (vd `echuong mua bo 2`)
//   echuong thu | ban | mo   thu hoạch / bán / mở rộng chuồng bằng lệnh gõ
// Luật và số liệu nằm ở utils/livestock.js và data/animals.js.
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
    StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const L = require('../utils/livestock');
const A = require('../data/animals');
const M = require('../data/materials');
const { eira, num } = require('../utils/format');

const COLOR = 0x8d6e3f;
const EPH = MessageFlags.Ephemeral;
const SESSION_MS = 5 * 60_000;

const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
function dur(ms) {
    if (ms >= A.H) return `${String(ms / A.H).replace('.', ',')} giờ`;
    return `${Math.round(ms / 60_000)} phút`;
}
function parseField(v) {
    const t = String(v ?? '').replace(/[.,\s]/g, '');
    if (!t) return null;
    return /^\d+$/.test(t) ? Number(t) : NaN;
}

// ---------- câu chữ ----------
function describe(sp) {
    const p = sp.produce;
    const profit = Math.round(A.profitPerHour(sp)).toLocaleString('vi-VN');
    if (!p) return `nuôi ${dur(sp.finishMs)} rồi bán thịt ${num(sp.meat)} · lãi ≈ ${profit}/giờ/ô`;
    return `${p.emoji} ${p.name} ×${p.rounds} (${num(p.value)}/lứa, cách ${dur(p.intervalMs)}) → sau lứa cuối +${dur(sp.finishMs)} bán thịt ${num(sp.meat)} · lãi ≈ ${profit}/giờ/ô`;
}
const resultLines = (lines, key) => lines.map((l) => `${l.sp.emoji} ${l.sp.name} ×${l.count}${key ? ` ${l.sp.produce.emoji} ${l.sp.produce.name}` : ''}: **+${num(l.value)}**`).join('\n');

function errorText(r) {
    switch (r.reason) {
        case 'species': return 'Không có loài này. Gõ `echuong` rồi bấm **Mua vật nuôi** để xem danh sách.';
        case 'qty': return 'Số lượng phải là số nguyên từ 1 trở lên.';
        case 'full': return r.free
            ? `Chuồng chỉ còn trống **${r.free}** ô (bạn đang có ${r.capacity} ô). Hãy mua ít hơn hoặc mở rộng chuồng.`
            : `Chuồng đã đầy (${r.capacity} ô). Bán bớt hoặc mở rộng chuồng để nuôi thêm.`;
        case 'money': return `Bạn cần **${num(r.cost)}** Eira.`;
        case 'max': return `Chuồng đã mở tối đa ${A.MAX_SLOTS} ô.`;
        case 'none': return r.nextAt ? `Chưa có gì để làm. Việc tiếp theo ${ts(r.nextAt)}.` : 'Chưa có gì để làm. Chuồng của bạn đang trống.';
        default: return 'Không thực hiện được.';
    }
}
const buyText = (r) => `✅ Đã mua **${r.qty}** ${r.sp.emoji} ${r.sp.name} với ${eira(r.cost)}. Chuồng còn trống ${r.free} ô.` +
    (r.sp.produce ? `\n${r.sp.produce.emoji} Lứa ${r.sp.produce.name} đầu tiên thu được sau ${dur(r.sp.produce.intervalMs)}.` : `\n🥩 Bán được thịt sau ${dur(r.sp.finishMs)}.`);
const collectText = (r) => `${resultLines(r.lines, true)}\n**Tổng thu: +${num(r.total)}** Eira.${r.nextAt ? `\nViệc tiếp theo ${ts(r.nextAt)}.` : ''}`;
const sellText = (r) => `🥩 Đã bán ${r.count} con:\n${resultLines(r.lines, false)}\n**Tổng thu: +${num(r.total)}** Eira. Ô chuồng đã trống ra.`;
const expandText = (r) => `🏗️ Đã mở rộng chuồng lên **${r.capacity}/${A.MAX_SLOTS}** ô (${eira(r.cost)}).` + (r.next ? ` Ô kế tiếp: ${eira(r.next)}.` : ' Chuồng đã mở tối đa.');

// ---------- màn hình chuồng ----------
function animalLine(a) {
    const sp = a.sp;
    switch (a.state) {
        case 'ready': return `${sp.emoji} **${sp.name}** · ${sp.produce.emoji} ${sp.produce.name} lứa ${a.roundsDone + 1}/${a.rounds} **sẵn sàng thu** (+${num(sp.produce.value)})`;
        case 'producing': return `${sp.emoji} **${sp.name}** · ${sp.produce.emoji} ${sp.produce.name} lứa ${a.roundsDone + 1}/${a.rounds} ${ts(a.readyAt)}`;
        case 'finishing': return `${sp.emoji} **${sp.name}** · 🥩 bán được ${ts(a.sellAt)}`;
        default: return `${sp.emoji} **${sp.name}** · 🥩 **đủ lớn, sẵn sàng bán** (+${num(sp.meat)})`;
    }
}

function penPayload(uid, now = Date.now()) {
    const v = L.penView(uid, now);
    const lines = [];
    if (v.ready || v.sellable) {
        const bits = [];
        if (v.ready) bits.push(`**${v.ready}** con có thể thu hoạch (+${num(v.readyValue)})`);
        if (v.sellable) bits.push(`**${v.sellable}** con có thể bán (+${num(v.sellValue)})`);
        lines.push(`🔔 ${bits.join(' · ')}`, '');
    }
    for (let i = 1; i <= A.MAX_SLOTS; i++) {
        if (i <= v.animals.length) lines.push(`\`${i}\` ${animalLine(v.animals[i - 1])}`);
        else if (i <= v.capacity) lines.push(`\`${i}\` ⬜ Ô trống`);
        else lines.push(`\`${i}\` 🔒 Ô khóa${i === v.capacity + 1 ? ` · mở rộng ${num(v.expandCost)} Eira` : ''}`);
    }
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('🏡 Chuồng trại của bạn').setDescription(lines.join('\n'))
        .setFooter({ text: `Chuồng ${v.capacity}/${A.MAX_SLOTS} ô · còn trống ${v.free} ô · nuôi lẫn loài đều được` });
    const btn = (id, label, style, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
    const row = new ActionRowBuilder().addComponents(
        btn('ch:collect', `Thu hoạch (${v.ready})`, ButtonStyle.Success, v.ready === 0),
        btn('ch:sell', `Bán (${v.sellable})`, ButtonStyle.Danger, v.sellable === 0),
        btn('ch:shop', 'Mua vật nuôi', ButtonStyle.Primary, v.free === 0),
        btn('ch:expand', v.expandCost == null ? 'Chuồng đã tối đa' : `Mở rộng +1 ô (${num(v.expandCost)})`, ButtonStyle.Secondary, v.expandCost == null),
        btn('ch:ref', 'Làm mới', ButtonStyle.Secondary),
    );
    return { v, payload: { content: '', embeds: [embed], components: [row] } };
}

// ---------- màn hình cửa hàng vật nuôi ----------
function shopPayload(uid, now = Date.now()) {
    const v = L.penView(uid, now);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('🛒 Mua vật nuôi')
        .setDescription([
            ...A.SPECIES.map((sp) => `${sp.emoji} **${sp.name}** (${sp.kind}) · **${num(sp.price)}** Eira\n└ ${describe(sp)}`),
            '',
            'Chọn một loài trong danh sách bên dưới, rồi nhập số con muốn mua.',
        ].join('\n'))
        .setFooter({ text: `Chuồng còn trống ${v.free} ô · không cần cấp hay kinh nghiệm để mua` });
    const menu = new StringSelectMenuBuilder().setCustomId('ch:sel').setPlaceholder('Chọn loài muốn mua…').addOptions(A.SPECIES.map((sp) => ({
        label: cut(`${sp.name} · ${num(sp.price)} Eira`, 100),
        description: cut(sp.produce ? `${sp.produce.rounds} lứa ${sp.produce.name} rồi bán thịt ${num(sp.meat)}` : `Nuôi ${dur(sp.finishMs)} rồi bán thịt ${num(sp.meat)}`, 100),
        value: sp.key,
        emoji: { name: sp.emoji },
    })));
    const back = new ButtonBuilder().setCustomId('ch:back').setLabel('Quay lại chuồng').setStyle(ButtonStyle.Secondary);
    return { v, payload: { content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(back)] } };
}

function buyModal(sp, free, modalId) {
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(`Mua ${sp.name} · ${num(sp.price)} Eira/con`, 45)).addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('qty').setLabel('Số con muốn mua').setStyle(TextInputStyle.Short)
                .setRequired(true).setMinLength(1).setMaxLength(2).setPlaceholder(`Chuồng còn trống ${free} ô`),
        ),
    );
}

function helpEmbed() {
    return new EmbedBuilder().setColor(COLOR).setTitle('🏡 Chuồng trại')
        .setDescription([
            `• Chuồng có **${A.START_SLOTS} ô** ban đầu, mở rộng dần tới **${A.MAX_SLOTS} ô** (${A.SLOT_PRICE.map(num).join(' → ')} Eira). Mỗi ô nuôi một con, loài nào cũng được.`,
            '• Mua con vật **không cần cấp hay kinh nghiệm**. Bấm **Mua vật nuôi**, chọn loài rồi nhập số con.',
            '• Con vật có sản phẩm (sữa, trứng, len) thì thu từng lứa, **lứa sau tính từ lúc bạn thu lứa trước**. Thu đủ lứa rồi đợi thêm một lúc mới bán được thịt. Bán xong ô chuồng trống ra.',
            '',
            ...A.SPECIES.map((sp) => `${sp.emoji} **${sp.name}** ${num(sp.price)} · ${describe(sp)}`),
            '',
            '`echuong mua <loài> [số]` · `echuong thu` · `echuong ban` · `echuong mo`',
        ].join('\n'));
}

// ---------- phiên làm việc có nút bấm ----------
async function startSession(msg) {
    const uid = msg.author.id;
    const sent = await msg.reply(penPayload(uid).payload);
    const collector = sent.createMessageComponentCollector({
        time: SESSION_MS,
        filter: (i) => {
            if (i.user.id === uid) return true;
            i.reply({ content: 'Đây không phải chuồng của bạn nhé! Gõ `echuong` để mở chuồng của riêng bạn.', flags: EPH }).catch(() => {});
            return false;
        },
    });
    const showPen = (i) => i.update(penPayload(uid).payload);
    const act = async (i, r, okText) => {
        await showPen(i);
        return i.followUp({ content: r.ok ? okText(r) : errorText(r), flags: EPH });
    };

    async function handleSelect(i) {
        const sp = A.byKey.get(i.values[0]);
        if (!sp) return i.reply({ content: errorText({ reason: 'species' }), flags: EPH });
        const free = L.penView(uid).free;
        if (free === 0) return i.reply({ content: errorText({ reason: 'full', free: 0, capacity: L.penView(uid).capacity }), flags: EPH });
        const modalId = `ch:m:${sp.key}:${i.id}`;
        await i.showModal(buyModal(sp, free, modalId));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const qty = parseField(m.fields.getTextInputValue('qty'));
        await m.deferUpdate();
        if (qty === null || Number.isNaN(qty) || qty < 1) return m.followUp({ content: errorText({ reason: 'qty' }), flags: EPH });
        const r = L.buyAnimals(uid, sp.key, qty);
        if (!r.ok) return m.followUp({ content: errorText(r), flags: EPH });
        await m.editReply(penPayload(uid).payload).catch(() => {});
        return m.followUp({ content: buyText(r), flags: EPH });
    }

    collector.on('collect', async (i) => {
        try {
            const action = i.customId.split(':')[1];
            if (action === 'ref' || action === 'back') return await showPen(i);
            if (action === 'collect') return await act(i, L.collect(uid), collectText);
            if (action === 'sell') return await act(i, L.sell(uid), sellText);
            if (action === 'expand') return await act(i, L.expandPen(uid), expandText);
            if (action === 'shop') return await i.update(shopPayload(uid).payload);
            if (action === 'sel') return await handleSelect(i);
            return null;
        } catch (e) {
            console.error('[echuong] lỗi khi xử lý nút', e);
            const body = { content: 'Có lỗi khi xử lý, thử lại nhé.', flags: EPH };
            if (i.deferred || i.replied) i.followUp(body).catch(() => {}); else i.reply(body).catch(() => {});
            return null;
        }
    });
    collector.on('end', () => { sent.edit({ components: [] }).catch(() => {}); });
    return sent;
}

module.exports = {
    name: 'chuong',
    aliases: ['nuoi'],
    description: 'Chuồng trại: nuôi gà, vịt, heo, cừu, bò, thu sữa / trứng / len rồi bán thịt',
    async run(msg, args) {
        const sub = M.norm(args[0]);
        if (!sub) return startSession(msg);
        const uid = msg.author.id;
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (sub === 'mua') {
            const sp = L.findSpecies(args[1]);
            if (!sp) return msg.reply(`${errorText({ reason: 'species' })}\nCách dùng: \`echuong mua <loài> [số]\` (loài: ${A.SPECIES.map((s) => `\`${s.key}\``).join(', ')}).`);
            const qty = args[2] === undefined ? 1 : parseField(args[2]);
            if (qty === null || Number.isNaN(qty)) return msg.reply(errorText({ reason: 'qty' }));
            const r = L.buyAnimals(uid, sp.key, qty);
            return msg.reply(r.ok ? buyText(r) : errorText(r));
        }
        if (sub === 'thu') { const r = L.collect(uid); return msg.reply(r.ok ? collectText(r) : errorText(r)); }
        if (sub === 'ban') { const r = L.sell(uid); return msg.reply(r.ok ? sellText(r) : errorText(r)); }
        if (sub === 'mo' || sub === 'morong') { const r = L.expandPen(uid); return msg.reply(r.ok ? expandText(r) : errorText(r)); }
        return msg.reply('Lệnh con không đúng. Gõ `echuong help` để xem hướng dẫn.');
    },
};