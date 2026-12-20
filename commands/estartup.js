// commands/estartup.js: DỰ ÁN CỦA TÔI. Gõ `estartup` (hoặc `eduan`, `ekn`).
//   estartup          bảng điều khiển: dự án của bạn (tình trạng, tiền, hàng) + cổ phần bạn đang giữ ở các dự án khác,
//                     kèm đúng những nút cần dùng: Lập dự án / Đổi giá / Bơm vốn / Hủy dự án / Làm mới
//   Mỗi người chỉ có MỘT dự án một lúc nên mọi lệnh của chủ không cần gõ số dự án:
//   estartup tao <vốn> <nhóm> <cổ phần chủ giữ> <tên>   (cách nhanh thay cho nút Lập dự án)
//   estartup gia <giá> · estartup bom <tiền> · estartup huy
// Xem thị trường, mua bán cổ phần và mua hàng từ xưởng: lệnh `ecp`. Luật và công thức: utils/startup.js.
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, MessageFlags, ModalBuilder,
    StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const st = require('../utils/startup');
const M = require('../data/materials');
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');
const { MAT } = require('../emojis');

const COLOR = 0x16a085;
const EPH = MessageFlags.Ephemeral;
const SESSION_MS = 5 * 60_000;
const FAMS = ['day', 'luoi', 'than', 'phukien'];
const STATUS = {
    funding: '🟡 Đang gọi vốn', active: '🟢 Đang hoạt động', frozen: '🧊 Đóng băng (lỗ nặng)',
    closed: '✅ Đã kết thúc', bankrupt: '💥 Phá sản', failed: '❌ Gọi vốn thất bại', cancelled: '🚫 Đã hủy',
};
const NO_PROJECT = 'Bạn chưa có dự án nào đang chạy. Gõ `estartup` rồi bấm **Lập dự án**.';

const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const pct = (x) => `${Math.round(x * 100)}%`;
const bar = (ratio, len = 10) => { const f = Math.max(0, Math.min(len, Math.round(ratio * len))); return '▰'.repeat(f) + '▱'.repeat(len - f); };
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const famTitle = (k) => M.famOf(k).title;
const unitLabel = (fam) => `${MAT[fam][0]} ${M.matName(fam, 1)}`;
const cmpBot = (price) => {
    const d = Math.round((1 - price / M.TIER1_PRICE) * 100);
    return d > 0 ? `rẻ hơn bot ${d}%` : 'bằng giá bot';
};
// Số tiền người chơi gõ: 1m, 500k, 1000000, 1.000.000 đều được. Trống -> null, sai -> NaN
function parseMoney(v) {
    const t = String(v ?? '').trim().toLowerCase().replace(/\s/g, '');
    if (!t) return null;
    const plain = /^\d{1,3}([.,]\d{3})+$/.test(t) ? t.replace(/[.,]/g, '') : t;
    const { bet, special } = parseBet(plain, 0);
    return special || !Number.isSafeInteger(bet) ? NaN : bet;
}
const parseCount = (v) => { const t = String(v ?? '').replace(/[.,\s]/g, ''); return /^\d+$/.test(t) ? Number(t) : NaN; };

// ---------- câu chữ ----------
function createError(r) {
    const c = st.cfg;
    switch (r.reason) {
        case 'level': return `Cần câu của bạn phải đạt **cấp ${r.need}** mới lập được dự án (hiện cấp ${r.level}).`;
        case 'name': return `Tên dự án dài ${c.NAME_MIN}–${c.NAME_MAX} ký tự, chỉ gồm chữ, số, dấu cách, dấu chấm, gạch ngang.`;
        case 'goal': return `Vốn gọi phải từ ${num(c.MIN_GOAL)} đến ${num(c.MAX_GOAL)} Eira và là bội của ${num(c.GOAL_STEP)}.`;
        case 'fam': return 'Nhóm vật liệu không đúng. Chọn một trong: `day`, `luoi`, `than`, `phukien`.';
        case 'oshares': return `Chủ phải giữ từ **${r.min}** đến **${r.max}** cổ phần.`;
        case 'busy': return `Bạn đang có dự án **#${r.id}** chưa kết thúc. Mỗi người chỉ làm một dự án một lúc.`;
        case 'dupname': return 'Tên này đã có dự án đang chạy dùng (hoặc trùng tên dự án do bot chạy), chọn tên khác nhé.';
        case 'money': return `Bạn cần **${num(r.cost)}** Eira (vốn chủ ${num(r.stake)} + phí niêm yết ${num(r.fee)}).`;
        default: return 'Không lập được dự án.';
    }
}
function projectLines(v) {
    const lines = [];
    const head = `${STATUS[v.status]} · **#${v.id} ${v.name}** · Xưởng ${famTitle(v.fam).toLowerCase()} (sản xuất ${unitLabel(v.fam)})`;
    lines.push(head);
    if (v.status === 'funding') {
        lines.push(
            `Đã bán **${v.sold_shares}/${num(st.cfg.SHARES)}** cổ phần (${eira(v.vault)} / ${eira(v.goal)}) · giá 1 cổ phần ${eira(v.sharePrice)}`,
            `Đóng gọi vốn ${ts(v.fund_ends)}. Đủ vốn mới chạy, không đủ thì mọi người được hoàn tiền (trừ phí niêm yết).`,
            `Mọi người góp vốn bằng \`ecp mua ${v.id} <số cổ phần>\`.`,
        );
    } else {
        lines.push(
            `💰 Kho tiền: **${eira(v.vault)}** · 📦 Hàng tồn: **${num(v.stock)}**/${num(v.stockMax)} (sản xuất tối đa ${num(v.perHour)}/giờ)`,
            `🏷️ Giá bán: **${num(v.price)}**/món (${cmpBot(v.price)})`,
            `📊 Giá trị sổ sách: ${eira(v.book)} ${bar(v.health)} **${pct(v.health)}** vốn gốc`,
            `🧾 Đã bán ${num(v.sold_units)} món · doanh thu ${eira(v.earned)} · cổ tức đã chia ${eira(v.paid)}`,
            `⏳ Kết thúc ${ts(v.ends_at)}`,
        );
        if (v.status === 'frozen') lines.push(`⚠️ Sẽ **phá sản** ${ts(v.frozen_at + st.cfg.GRACE_MS)} nếu không bơm vốn cứu. Bấm **Bơm vốn**.`);
    }
    return lines;
}

// ---------- bảng điều khiển ----------
function panelPayload(uid) {
    const id = st.ownerProject(uid);
    let v = id ? st.getView(id) : null;
    if (v && !st.LIVE.includes(v.status)) v = null;
    const mine = st.myStartups(uid);
    const embed = new EmbedBuilder().setColor(v?.status === 'frozen' ? 0x3498db : COLOR).setTitle('🏭 Dự án của tôi');
    const lines = [];
    if (v) lines.push(...projectLines(v));
    else {
        const c = st.cfg;
        const [omin, omax] = st.ownerShareRange();
        lines.push(
            'Bạn chưa có dự án. Lập một **xưởng** gọi vốn từ mọi người, xưởng sản xuất nguyên liệu và bán **rẻ hơn cửa hàng của bot**.',
            `Cần câu cấp **${c.MIN_ROD_LEVEL}+**, giữ ${omin}–${omax} cổ phần (khóa tới khi kết thúc), phí niêm yết ${Math.round(c.LIST_FEE_PCT * 100)}% (tối thiểu ${num(c.LIST_FEE_MIN)}). Bấm **Lập dự án**.`,
        );
    }
    const others = mine.live.filter((s) => !v || s.id !== v.id);
    if (others.length || mine.past.length) {
        const line = (s) => `**#${s.id} ${cut(s.name, 30)}** · ${STATUS[s.status]} · ${s.my_shares} cp (${((s.my_shares / st.cfg.SHARES) * 100).toFixed(1)}%)`;
        lines.push('', '**Cổ phần tôi đang giữ** (xem và mua bán ở `ecp`)');
        if (others.length) lines.push(...others.map(line));
        if (mine.past.length) lines.push('_Đã kết thúc gần đây:_', ...mine.past.map(line));
    }
    embed.setDescription(lines.join('\n').slice(0, 4000));
    const btn = (cid, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(cid).setLabel(label).setStyle(style);
    let row;
    if (!v) row = [btn('es:new', 'Lập dự án', ButtonStyle.Success), btn('es:rf', 'Làm mới')];
    else if (v.status === 'funding') row = [btn('es:cancel', 'Hủy dự án', ButtonStyle.Danger), btn('es:rf', 'Làm mới')];
    else if (v.status === 'frozen') row = [btn('es:topup', 'Bơm vốn cứu dự án', ButtonStyle.Success), btn('es:price', 'Đổi giá'), btn('es:rf', 'Làm mới')];
    else row = [btn('es:price', 'Đổi giá', ButtonStyle.Primary), btn('es:topup', 'Bơm vốn'), btn('es:rf', 'Làm mới')];
    return { v, payload: { content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(row)] } };
}

function famPayload() {
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('🏭 Lập dự án: chọn loại xưởng')
        .setDescription([
            ...FAMS.map((k) => `**Xưởng ${famTitle(k).toLowerCase()}** · sản xuất ${unitLabel(k)}`),
            '',
            `Xưởng bán nguyên liệu bậc 1 **rẻ hơn cửa hàng của bot** (${num(M.TIER1_PRICE)} Eira). Chọn một loại, rồi nhập tên, vốn gọi và số cổ phần bạn giữ.`,
        ].join('\n'));
    const menu = new StringSelectMenuBuilder().setCustomId('es:fam').setPlaceholder('Chọn loại xưởng…').addOptions(FAMS.map((k) => ({
        label: `Xưởng ${famTitle(k).toLowerCase()}`, description: cut(`Sản xuất ${M.matName(k, 1)}`, 100), value: k,
    })));
    const back = new ButtonBuilder().setCustomId('es:back').setLabel('Quay lại').setStyle(ButtonStyle.Secondary);
    return { payload: { content: '', embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(back)] } };
}

// ---------- hộp thoại ----------
function createModal(fam, modalId) {
    const c = st.cfg;
    const [omin, omax] = st.ownerShareRange();
    const row = (input) => new ActionRowBuilder().addComponents(input);
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(`Lập dự án: Xưởng ${famTitle(fam).toLowerCase()}`, 45)).addComponents(
        row(new TextInputBuilder().setCustomId('name').setLabel('Tên dự án').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(c.NAME_MIN).setMaxLength(c.NAME_MAX).setPlaceholder('Ví dụ: Xưởng Dây Eira')),
        row(new TextInputBuilder().setCustomId('goal').setLabel('Vốn gọi (vd 1m, 500k hoặc 1.000.000)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12).setPlaceholder(`Từ ${num(c.MIN_GOAL)} đến ${num(c.MAX_GOAL)}, bội của ${num(c.GOAL_STEP)}`)),
        row(new TextInputBuilder().setCustomId('shares').setLabel(`Số cổ phần chủ giữ (${omin} đến ${omax})`).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(4).setPlaceholder(`Ví dụ: ${omin + Math.round((omax - omin) / 4)}`)),
    );
}
function singleModal(modalId, title, id, label, placeholder, maxLength = 12) {
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(title, 45)).addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(cut(label, 45)).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(maxLength).setPlaceholder(cut(placeholder, 100))),
    );
}

// ---------- hành động của chủ dự án (dùng chung cho nút và lệnh gõ) ----------
function createParams(name, goal, fam, ownerShares) { return { name, goal, fam, ownerShares }; }

function createConfirmEmbed(pre) {
    return new EmbedBuilder().setColor(COLOR).setTitle('🚀 Xác nhận lập dự án')
        .setDescription([
            `**${pre.name}** · Xưởng ${pre.family.title.toLowerCase()} (sản xuất ${unitLabel(pre.family.key)})`,
            `Vốn gọi: **${num(pre.goal)}** Eira = ${num(st.cfg.SHARES)} cổ phần × ${num(pre.price)}`,
            `Bạn giữ **${pre.shares}** cổ phần: ${eira(pre.stake)} (vào kho dự án, khóa tới khi kết thúc)`,
            `Phí niêm yết: ${eira(pre.fee)} (**không hoàn lại**)`,
            `**Tổng phải trả: ${eira(pre.total)}**`,
            '',
            `Gọi vốn trong ${Math.round(st.cfg.FUND_MS / st.HOUR)} giờ. Không đủ vốn thì mọi người được hoàn tiền (trừ phí niêm yết).`,
        ].join('\n'));
}
function topupConfirmEmbed(v, amount) {
    return new EmbedBuilder().setColor(COLOR).setTitle('💉 Xác nhận bơm vốn')
        .setDescription([
            `Dự án **${v.name}** (#${v.id}) · hiện còn ${pct(v.health)} vốn gốc`,
            `Bơm thêm: **${eira(amount)}** vào kho dự án.`,
            '',
            '⚠️ Đây là tiền **tặng cho dự án**: không phát hành cổ phần mới, **không rút lại được**, chỉ quay về bạn qua cổ tức / tất toán theo phần cổ phần bạn nắm.',
            v.status === 'frozen' ? `Dự án chạy lại khi giá trị sổ sách đạt ${pct(st.cfg.RESUME_RATIO)} vốn gốc.` : '',
        ].filter(Boolean).join('\n'));
}
function cancelConfirmEmbed(v) {
    return new EmbedBuilder().setColor(0xc0392b).setTitle('🚫 Xác nhận hủy dự án')
        .setDescription(`Hủy dự án **${v.name}** (#${v.id}) khi còn đang gọi vốn? Mọi người được hoàn tiền, nhưng **phí niêm yết bạn đã trả không hoàn lại**.`);
}

function doPrice(uid, price) {
    const id = st.ownerProject(uid);
    if (!id) return NO_PROJECT;
    const r = st.setPrice(uid, id, price);
    if (r.ok) return `🏷️ Đã đổi giá bán thành **${num(r.price)}** Eira/món (${cmpBot(r.price)}).`;
    return {
        none: 'Không có dự án này.', owner: 'Chỉ chủ dự án mới đổi được giá.', ended: 'Dự án đã kết thúc.',
        range: `Giá phải từ **${num(r.lo)}** đến **${num(r.hi)}** Eira (giá bot: ${num(M.TIER1_PRICE)}).`,
    }[r.reason] || 'Không đổi giá được.';
}
function doTopup(uid, amount) {
    const id = st.ownerProject(uid);
    if (!id) return NO_PROJECT;
    const r = st.topUp(uid, id, amount);
    if (!r.ok) return { state: 'Dự án không còn chạy nữa.', money: 'Bạn không đủ tiền.', owner: 'Chỉ chủ dự án mới bơm vốn được.', none: 'Không có dự án này.', amount: 'Số tiền phải là số nguyên từ 1 trở lên.' }[r.reason] || 'Không bơm được.';
    return `💉 Đã bơm ${eira(r.amount)} vào dự án. Giá trị sổ sách: **${pct(r.ratio)}** vốn gốc.${r.resumed ? '\n🔥 Dự án đã **hoạt động trở lại**!' : ''}`;
}
function doCancel(uid) {
    const id = st.ownerProject(uid);
    if (!id) return NO_PROJECT;
    const r = st.cancel(uid, id);
    if (r.ok) return '🚫 Đã hủy dự án. Mọi người được hoàn tiền (phí niêm yết bạn đã trả không hoàn lại).';
    return { none: 'Không có dự án này.', owner: 'Chỉ chủ dự án mới hủy được.', notfunding: 'Chỉ hủy được khi dự án còn đang gọi vốn.' }[r.reason] || 'Không hủy được.';
}

// Hỏi xác nhận bằng hai nút; `send` gửi tin nhắn (trả về tin nhắn chờ được nút bấm). Trả về { click, yes } hoặc null nếu hết giờ.
async function confirmFlow(send, uid, embed, label) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('es:yes').setLabel(label).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('es:no').setLabel('Hủy').setStyle(ButtonStyle.Secondary),
    );
    const sent = await send({ embeds: [embed], components: [row] });
    try {
        const click = await sent.awaitMessageComponent({ componentType: ComponentType.Button, time: 30_000, filter: (i) => i.user.id === uid });
        return { click, yes: click.customId === 'es:yes' };
    } catch {
        sent.edit({ content: '⌛ Hết thời gian, chưa làm gì.', embeds: [], components: [] }).catch(() => {});
        return null;
    }
}
const finish = (click, content) => click.update({ content, embeds: [], components: [] }).catch(() => {});

// Lập dự án có xác nhận. Trả về chuỗi kết quả (hoặc null nếu hết giờ / hủy) để người gọi báo lại.
async function createFlow(send, uid, params) {
    const pre = st.create(uid, params, Date.now(), { dryRun: true });
    if (!pre.ok) return { text: createError(pre) };
    const c = await confirmFlow(send, uid, createConfirmEmbed(pre), 'Lập dự án');
    if (!c) return { text: null };
    if (!c.yes) { await finish(c.click, 'Đã hủy.'); return { text: null }; }
    const res = st.create(uid, params);
    if (!res.ok) { await finish(c.click, createError(res)); return { text: null, done: false }; }
    await finish(c.click, `🎉 Đã lập dự án **${res.name}** (#${res.id}). Mời mọi người góp vốn: \`ecp mua ${res.id} <số cổ phần>\`. ` +
        `Còn ${num(st.cfg.SHARES - res.shares)} cổ phần, đóng gọi vốn ${ts(res.fundEnds)}.`);
    return { text: null, done: true };
}
async function topupFlow(send, uid, amount) {
    const id = st.ownerProject(uid);
    const v = id ? st.getView(id) : null;
    if (!v || (v.status !== 'active' && v.status !== 'frozen')) return { text: v ? 'Chỉ bơm vốn được cho dự án đang chạy hoặc đang đóng băng.' : NO_PROJECT };
    const c = await confirmFlow(send, uid, topupConfirmEmbed(v, amount), 'Bơm vốn');
    if (!c) return { text: null };
    if (!c.yes) { await finish(c.click, 'Đã hủy.'); return { text: null }; }
    await finish(c.click, doTopup(uid, amount));
    return { text: null, done: true };
}
async function cancelFlow(send, uid) {
    const id = st.ownerProject(uid);
    const v = id ? st.getView(id) : null;
    if (!v) return { text: NO_PROJECT };
    if (v.status !== 'funding') return { text: 'Chỉ hủy được khi dự án còn đang gọi vốn.' };
    const c = await confirmFlow(send, uid, cancelConfirmEmbed(v), 'Hủy dự án');
    if (!c) return { text: null };
    if (!c.yes) { await finish(c.click, 'Đã hủy.'); return { text: null }; }
    await finish(c.click, doCancel(uid));
    return { text: null, done: true };
}

function helpEmbed() {
    const c = st.cfg;
    const [lo, hi] = st.priceRange();
    const [omin, omax] = st.ownerShareRange();
    return new EmbedBuilder().setColor(COLOR).setTitle('🏭 Dự án của tôi')
        .setDescription([
            '`estartup` · bảng điều khiển dự án của bạn (nút **Lập dự án**, **Đổi giá**, **Bơm vốn**, **Hủy dự án**)',
            '`estartup tao <vốn> <nhóm> <cổ phần chủ giữ> <tên>` · lập nhanh, vd `estartup tao 1m day 300 Xưởng Dây Eira` (nhóm: `day` `luoi` `than` `phukien`)',
            '`estartup gia <giá>` · `estartup bom <tiền>` · `estartup huy` (không cần số dự án vì mỗi người chỉ có một)',
            '',
            '**Xem thị trường, mua bán cổ phần, mua hàng từ xưởng:** lệnh `ecp` (gõ `ecp help`).',
            '',
            '**Luật**',
            `• Mỗi dự án có **${num(c.SHARES)} cổ phần**, giá 1 cổ phần = vốn / ${num(c.SHARES)}. Vốn từ ${num(c.MIN_GOAL)} đến ${num(c.MAX_GOAL)} Eira, là bội của ${num(c.GOAL_STEP)}.`,
            `• Gọi vốn trong ${Math.round(c.FUND_MS / st.HOUR)} giờ. **Đủ vốn mới chạy**, không đủ thì hoàn tiền toàn bộ.`,
            `• Chủ cần cần câu **cấp ${c.MIN_ROD_LEVEL}+**, giữ ${omin}–${omax} cổ phần (khóa tới khi kết thúc), trả phí niêm yết ${Math.round(c.LIST_FEE_PCT * 100)}% (tối thiểu ${num(c.LIST_FEE_MIN)}). Mỗi người một dự án một lúc.`,
            '• **Tiền góp nằm trong kho dự án**, chủ không rút ra được.',
            `• Xưởng bán giá ${num(lo)}–${num(hi)} Eira/món (bot bán ${num(M.TIER1_PRICE)}). Chạy ${Math.round(c.LIFE_MS / st.DAY)} ngày rồi tất toán.`,
            `• Chia cổ tức mỗi ${Math.round(c.PAYOUT_MS / st.HOUR)} giờ từ lợi nhuận (thuế ${Math.round(c.TAX * 100)}%).`,
            `• **Có thể lỗ:** giá trị còn dưới ${pct(c.FREEZE_RATIO)} vốn thì **đóng băng**; ${Math.round(c.GRACE_MS / st.HOUR)} giờ không cứu thì **phá sản**. Bạn chỉ mất tối đa số đã góp, và vốn chủ gánh lỗ trước.`,
        ].join('\n'));
}

// ---------- phiên làm việc có nút bấm ----------
async function startSession(msg) {
    const uid = msg.author.id;
    const sent = await msg.reply(panelPayload(uid).payload);
    const collector = sent.createMessageComponentCollector({
        time: SESSION_MS,
        filter: (i) => {
            if (i.user.id === uid) return true;
            i.reply({ content: 'Đây không phải bảng của bạn nhé! Gõ `estartup` để mở bảng riêng.', flags: EPH }).catch(() => {});
            return false;
        },
    });
    const refresh = () => sent.edit(panelPayload(uid).payload).catch(() => {});
    const replyEph = async (i, body) => { await i.reply({ ...body, flags: EPH }); return i.fetchReply(); };

    async function handleCreate(i, fam) {
        const modalId = `es:m:new:${fam}:${i.id}`;
        await i.showModal(createModal(fam, modalId));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const name = String(m.fields.getTextInputValue('name') || '').trim();
        const goal = parseMoney(m.fields.getTextInputValue('goal'));
        const shares = parseCount(m.fields.getTextInputValue('shares'));
        await m.deferUpdate();
        if (goal === null || Number.isNaN(goal)) return m.followUp({ content: createError({ reason: 'goal' }), flags: EPH });
        const r = await createFlow((body) => m.followUp({ ...body, flags: EPH }), uid, createParams(name, goal, fam, shares));
        if (r.text) await m.followUp({ content: r.text, flags: EPH });
        return refresh();
    }
    async function handlePrice(i) {
        const id = st.ownerProject(uid);
        if (!id) return i.reply({ content: NO_PROJECT, flags: EPH });
        const [lo, hi] = st.priceRange();
        const modalId = `es:m:price:${i.id}`;
        await i.showModal(singleModal(modalId, 'Đổi giá bán', 'price', `Giá mỗi món (${num(lo)} đến ${num(hi)})`, `Giá bot: ${num(M.TIER1_PRICE)} Eira`, 6));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const price = parseCount(m.fields.getTextInputValue('price'));
        await m.deferUpdate();
        if (Number.isNaN(price)) return m.followUp({ content: 'Giá phải là số nguyên.', flags: EPH });
        await m.followUp({ content: doPrice(uid, price), flags: EPH });
        return refresh();
    }
    async function handleTopup(i) {
        const id = st.ownerProject(uid);
        if (!id) return i.reply({ content: NO_PROJECT, flags: EPH });
        const modalId = `es:m:topup:${i.id}`;
        await i.showModal(singleModal(modalId, 'Bơm vốn cứu dự án', 'amount', 'Số Eira bơm vào kho (vd 50k, 1m)', 'Tiền tặng cho dự án, không rút lại được'));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const amount = parseMoney(m.fields.getTextInputValue('amount'));
        await m.deferUpdate();
        if (amount === null || Number.isNaN(amount) || amount < 1) return m.followUp({ content: 'Số tiền phải là số nguyên từ 1 trở lên.', flags: EPH });
        const r = await topupFlow((body) => m.followUp({ ...body, flags: EPH }), uid, amount);
        if (r.text) await m.followUp({ content: r.text, flags: EPH });
        return refresh();
    }

    collector.on('collect', async (i) => {
        try {
            const [, action] = i.customId.split(':');
            if (action === 'rf' || action === 'back') return await i.update(panelPayload(uid).payload);
            if (action === 'new') return await i.update(famPayload().payload);
            if (action === 'fam') return await handleCreate(i, i.values[0]);
            if (action === 'price') return await handlePrice(i);
            if (action === 'topup') return await handleTopup(i);
            if (action === 'cancel') {
                const r = await cancelFlow((body) => replyEph(i, body), uid);
                if (r.text) await i.reply({ content: r.text, flags: EPH });
                return await refresh();
            }
            return null;
        } catch (e) {
            console.error('[estartup] lỗi khi xử lý nút', e);
            const body = { content: 'Có lỗi khi xử lý, thử lại nhé.', flags: EPH };
            if (i.deferred || i.replied) i.followUp(body).catch(() => {}); else i.reply(body).catch(() => {});
            return null;
        }
    });
    collector.on('end', () => { sent.edit({ components: [] }).catch(() => {}); });
    return sent;
}

// Lệnh cũ đã chuyển sang `ecp` hoặc vào bảng điều khiển
const MOVED = {
    ds: 'Danh sách dự án giờ nằm ở lệnh `ecp`.', list: 'Danh sách dự án giờ nằm ở lệnh `ecp`.', danhsach: 'Danh sách dự án giờ nằm ở lệnh `ecp`.',
    xem: 'Xem một dự án: `ecp <số dự án>`.', info: 'Xem một dự án: `ecp <số dự án>`.',
    gop: 'Góp vốn mua cổ phần: `ecp mua <số dự án> <số cổ phần>`.', dautu: 'Góp vốn mua cổ phần: `ecp mua <số dự án> <số cổ phần>`.',
    mua: 'Mua hàng từ xưởng: `ecp hang <số dự án> <số lượng>`. Mua cổ phần: `ecp mua <số dự án> <số cổ phần>`.', buy: 'Mua hàng từ xưởng: `ecp hang <số dự án> <số lượng>`.',
    cuatoi: 'Cổ phần bạn đang giữ hiện ngay ở đây: gõ `estartup`.', my: 'Cổ phần bạn đang giữ hiện ngay ở đây: gõ `estartup`.',
};

module.exports = {
    name: 'startup',
    aliases: ['kn', 'khoinghiep', 'duan'],
    description: 'Dự án của tôi: lập xưởng gọi vốn, đổi giá, bơm vốn, hủy bằng nút bấm',
    async run(msg, args) {
        const uid = msg.author.id;
        // Thông báo chờ (chia cổ tức, đóng băng, phá sản...) hiện ra trước khi làm lệnh
        const n = st.takeNotices(uid, 8);
        if (n.texts.length) {
            const body = n.texts.map((t) => `• ${t}`).join('\n').slice(0, 1900);
            await msg.reply(`🔔 **Thông báo khởi nghiệp**\n${body}${n.left ? `\n… còn ${n.left} thông báo nữa (gõ lệnh lần nữa để xem tiếp).` : ''}`).catch(() => {});
        }
        const sub = M.norm(args[0]);
        if (!sub) return startSession(msg);
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (MOVED[sub]) return msg.reply(MOVED[sub]);
        const send = (body) => msg.reply(body);
        const say = async (r) => { if (r.text) await msg.reply(r.text); };

        if (sub === 'tao' || sub === 'lap') {
            const rest = args.slice(1);
            const usage = 'Cách nhanh: `estartup tao <vốn> <nhóm> <cổ phần chủ giữ> <tên>`, vd `estartup tao 1m day 300 Xưởng Dây Eira`. Hoặc gõ `estartup` rồi bấm **Lập dự án**.';
            if (rest.length < 4) return msg.reply(usage);
            const goal = parseMoney(rest[0]);
            const fam = M.findFamily(rest[1]);
            return say(await createFlow(send, uid, createParams(rest.slice(3).join(' '), goal === null ? NaN : goal, fam?.key, parseCount(rest[2]))));
        }
        if (sub === 'gia') {
            const price = parseCount(args[1]);
            if (Number.isNaN(price)) return msg.reply('Cách dùng: `estartup gia <giá mỗi món>`');
            return msg.reply(doPrice(uid, price));
        }
        if (sub === 'bom') {
            const amount = parseMoney(args[1]);
            if (amount === null || Number.isNaN(amount) || amount < 1) return msg.reply('Cách dùng: `estartup bom <số tiền>`, vd `estartup bom 50k`');
            return say(await topupFlow(send, uid, amount));
        }
        if (sub === 'huy') return say(await cancelFlow(send, uid));
        return msg.reply('Lệnh con không đúng. Gõ `estartup help` để xem hướng dẫn.');
    },
};