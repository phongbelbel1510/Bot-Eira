// commands/ecophieu.js: CỔ PHIẾU, một lệnh duy nhất cho mọi việc mua bán. Gõ `ecophieu` (hoặc `ecp`).
//   ecp                          bảng thị trường, hai mục chuyển bằng nút: Dự án người chơi / Dự án do bot chạy
//   ecp <dự án>                  màn hình một dự án: biểu đồ giá, nút Mua / Bán (dự án người chơi có thêm sổ lệnh và Mua hàng)
//   ecp mua <dự án> <số> [giá]   mua cổ phần (đang gọi vốn: góp vốn; dự án bot: mua thẳng với bot)
//   ecp ban <dự án> [số] [giá]   bán cổ phần (dự án bot: bỏ trống số = bán hết)
//   ecp huy <dự án>              rút tin rao và lệnh mua chờ của bạn ở dự án người chơi
//   ecp hang <dự án> <số lượng>  mua nguyên liệu từ xưởng đang chạy (rẻ hơn cửa hàng của bot)
// <dự án> là số (3 hoặc #3), mã b1 đến b4 của dự án bot, hoặc tên gõ không dấu / gõ tắt.
// Lập và quản lý dự án CỦA BẠN (đổi giá, bơm vốn, hủy) ở lệnh `estartup`.
// Luật dự án người chơi: utils/startup.js. Dự án bot: utils/botfunds.js, giao diện: utils/fundui.js. Ảnh vẽ: utils/chart.js.
const {
    ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder,
    ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const st = require('../utils/startup');
const B = require('../utils/botfunds');
const F = require('../utils/fundui');
const M = require('../data/materials');
const { MAT } = require('../emojis');
const { eira, num } = require('../utils/format');
const { renderChart } = require('../utils/chart');

const COLOR = 0x2980b9;
const { EPH, pct, arrow, cut, parseField } = F;
const PER_PAGE = 8;
const SESSION_MS = 5 * 60_000;
const HOURS = (ms) => Math.round(ms / st.HOUR);
const parseCount = (t) => (/^\d+$/.test(String(t || '')) ? Number(t) : NaN);
const cmpBot = (price) => {
    const d = Math.round((1 - price / M.TIER1_PRICE) * 100);
    return d > 0 ? `rẻ hơn bot ${d}%` : 'bằng giá bot';
};

// ---------- tìm dự án theo số / mã / tên ----------
function resolveProject(tokens) {
    if (!tokens.length) return { error: 'Thiếu dự án. Gõ `ecp` để xem danh sách.' };
    if (tokens.length === 1 && /^#?\d+$/.test(tokens[0])) return { id: Number(tokens[0].replace('#', '')) };
    const key = M.norm(tokens.join(''));
    const live = st.listLive(100);
    const exact = live.filter((s) => M.norm(s.name) === key);
    if (exact.length === 1) return { id: exact[0].id };
    const starts = live.filter((s) => M.norm(s.name).startsWith(key));
    const pool = starts.length ? starts : live.filter((s) => M.norm(s.name).includes(key));
    if (pool.length === 1) return { id: pool[0].id };
    if (!pool.length) return { error: 'Không tìm thấy dự án nào khớp tên đó. Gõ `ecp` để xem danh sách.' };
    return { error: `Có nhiều dự án khớp: ${pool.slice(0, 5).map((s) => `**#${s.id}** ${s.name}`).join(', ')}. Dùng số dự án cho chắc nhé.` };
}
// Dự án bot (b1..b4, hoặc tên) được thử trước; còn lại là dự án của người chơi
function resolveTarget(tokens) {
    const fund = tokens.length ? B.findFund(tokens.join('')) : null;
    if (fund) return { kind: 'fund', key: fund.key };
    const p = resolveProject(tokens);
    return p.error ? p : { kind: 'project', id: p.id };
}

// args = [dự án..., số?, giá?]. Dạng `3 50 1100` hoặc `Tên Dự Án 50 1100` (lấy tối đa 2 số ở cuối)
function parseTarget(args) {
    let projTokens, nums = [];
    if (args.length && /^#?\d+$/.test(args[0])) { projTokens = [args[0]]; nums = args.slice(1, 3); }
    else {
        let i = args.length;
        while (i > 1 && nums.length < 2 && /^\d+$/.test(args[i - 1])) { nums.unshift(args[i - 1]); i--; }
        projTokens = args.slice(0, i);
    }
    return { projTokens, n: parseCount(nums[0]), price: nums[1] === undefined ? null : parseCount(nums[1]), hasN: nums.length > 0 };
}

// ---------- câu chữ ----------
function marketError(r) {
    switch (r.reason) {
        case 'none': return 'Không có dự án này.';
        case 'notmarket': return 'Dự án này không mở mua bán cổ phần (chưa chạy hoặc đã đóng).';
        case 'level': return `Cần câu phải đạt **cấp ${r.need}** mới mua bán cổ phần trên chợ được.`;
        case 'qty': return 'Số cổ phần phải là số nguyên từ 1 trở lên.';
        case 'cap': return `Mỗi người chỉ được nắm tối đa **${r.cap}** cổ phần một dự án (bạn đang giữ ${r.have}${r.pending ? `, đang chờ mua ${r.pending}` : ''}).`;
        case 'depth': return r.available
            ? `Chỉ có **${r.available}** cổ phần đang rao trong khung giá hợp lệ (và đúng mức giá tối đa nếu bạn đặt).`
            : 'Chưa có ai rao bán trong khung giá hợp lệ. Bạn có thể đặt lệnh mua có giá để chờ.';
        case 'money': return `Bạn cần **${num(r.cost)}** Eira.`;
        case 'owner': return 'Chủ dự án không được bán cổ phần (khóa tới khi dự án kết thúc).';
        case 'avail': return `Bạn chỉ rao bán được **${r.available}** cổ phần (đang khóa ${r.locked} vì mới mua chưa đủ ${HOURS(st.cfg.LOCK_MS)} giờ, đang rao ${r.listed}).`;
        case 'range': return `Giá hôm nay phải từ **${num(r.lo)}** đến **${num(r.hi)}** Eira mỗi cổ phần.`;
        case 'toomany': return `Bạn đang có ${r.max} lệnh chờ (tin rao và lệnh mua). Hủy bớt bằng nút Hủy lệnh hoặc \`ecp huy <dự án>\` rồi đặt tiếp.`;
        default: return 'Không thực hiện được.';
    }
}
function bidText(r) {
    const out = [];
    if (r.filled) out.push(`✅ Mua được **${num(r.filled)}** cổ phần với ${eira(r.fillCost)} (trung bình ${num(Math.round(r.avg))}/cp). Cổ phần bị khóa ${HOURS(st.cfg.LOCK_MS)} giờ trước khi bán lại.`);
    if (r.rest) out.push(`⏳ Còn **${num(r.rest)}** cổ phần đang **chờ** ở giá **${num(r.price)}**, đã giữ ${eira(r.escrow)} (hết hạn sau ${HOURS(st.cfg.BID_TTL_MS)} giờ, hủy bất kỳ lúc nào để lấy lại tiền).`);
    return out.join('\n');
}
function askText(r) {
    const out = [];
    if (r.sold) out.push(`✅ Bán được **${num(r.sold)}** cổ phần, nhận ${eira(r.net)} (đã trừ phí ${num(r.fee)}).`);
    if (r.rest) out.push(`📤 Còn **${num(r.rest)}** cổ phần đang rao giá **${num(r.price)}** (khung hôm nay ${num(r.band.lo)}–${num(r.band.hi)}, giá neo ${num(r.band.anchor)}). ` +
        `Bán được sẽ trừ phí ${st.cfg.MARKET_FEE_PCT}%, tin tự hết hạn sau ${Math.round(st.cfg.LISTING_TTL_MS / st.DAY)} ngày.`);
    if (r.s.status === 'frozen' && r.rest) out.push('🧊 Dự án đang đóng băng nên có thể khó tìm người mua.');
    return out.join('\n');
}
function goodsError(r) {
    return {
        none: 'Không có dự án này.',
        noshop: 'Đội thương thuyền không bán hàng.',
        notactive: 'Dự án này hiện không bán hàng (chưa chạy, đã đóng hoặc đang đóng băng).',
        qty: 'Số lượng phải là số nguyên từ 1 trở lên.',
        max: `Mỗi lần mua tối đa ${num(r.max)} món.`,
        stock: `Xưởng chỉ còn **${num(r.stock)}** món trong kho.`,
        money: `Bạn cần **${num(r.cost)}** Eira.`,
    }[r.reason] || 'Không mua được.';
}
const goodsText = (r) => `🛒 Mua **${num(r.qty)}** ${MAT[r.fam][0]} ${M.matName(r.fam, 1)} với ${eira(r.cost)} (${num(r.unit)}/món). ` +
    `Tiết kiệm **${num(r.saved)}** Eira so với cửa hàng bot. Dùng \`eghep\` để ghép lên bậc cao.`;
function quoteEmbed(v, q) {
    const byPrice = new Map();
    for (const f of q.fills) byPrice.set(f.price, (byPrice.get(f.price) || 0) + f.qty);
    const over = q.avg / q.anchor - 1;
    return new EmbedBuilder().setColor(v.status === 'frozen' ? 0x3498db : COLOR).setTitle(`📈 Mua cổ phần ${cut(v.name, 60)}`)
        .setDescription([
            [...byPrice].map(([price, qty]) => `• ${num(qty)} cp × ${num(price)}`).join('\n'),
            `**Tổng: ${eira(q.total)}** cho ${num(q.n)} cổ phần (trung bình ${num(Math.round(q.avg))}/cp)`,
            `Giá neo: ${num(q.anchor)} · khung hôm nay: ${num(q.band.lo)}–${num(q.band.hi)}`,
            over > 0.05 ? `⚠️ Giá trung bình **cao hơn giá neo ${pct(over)}**.` : '',
            v.status === 'frozen' ? '🧊 **Dự án đang đóng băng.** Nếu không được cứu kịp thì sẽ phá sản và bạn có thể mất vốn.' : '',
            `Cổ phần mua về bị khóa ${HOURS(st.cfg.LOCK_MS)} giờ trước khi bán lại.`,
        ].filter(Boolean).join('\n'));
}

// ---------- hướng dẫn ----------
function helpEmbed() {
    const c = st.cfg;
    return new EmbedBuilder().setColor(COLOR).setTitle('📈 Cổ phiếu')
        .setDescription([
            '`ecp` · bảng thị trường (nút chuyển giữa **Dự án người chơi** và **Dự án do bot chạy**)',
            '`ecp <dự án>` · biểu đồ giá và nút Mua / Bán của một dự án',
            '`ecp mua <dự án> <số>` · mua cổ phần (dự án người chơi đặt thêm giá thì thành lệnh chờ)',
            '`ecp ban <dự án> [số]` · bán cổ phần',
            '`ecp huy <dự án>` · rút tin rao và lệnh chờ',
            '`ecp hang <dự án> <số lượng>` · mua nguyên liệu rẻ từ xưởng đang chạy',
            '',
            '`<dự án>` là số (vd `3`), mã `b1`…`b4` của dự án bot, hoặc tên không dấu gõ tắt (vd `dayeira`, `haiau`).',
            'Lập và quản lý dự án của bạn (đổi giá, bơm vốn, hủy): lệnh `estartup`.',
            '',
            '**Dự án của người chơi**',
            `• Giá mỗi ngày chỉ lệch ±${c.DAY_BAND_PCT}% so với giá chốt hôm trước, và luôn trong ${c.ANCHOR_LO_PCT}–${c.ANCHOR_HI_PCT}% **giá neo** (giá trị sổ sách mỗi cổ phần).`,
            '• Khớp lệnh ưu tiên giá tốt nhất, cùng giá thì lệnh đặt trước. Giá khớp là giá của lệnh đã nằm sẵn.',
            `• Người bán trả phí ${c.MARKET_FEE_PCT}% (bị đốt). Cổ phần mới mua bị khóa ${HOURS(c.LOCK_MS)} giờ mới bán lại được.`,
            `• Lệnh mua chờ hết hạn sau ${HOURS(c.BID_TTL_MS)} giờ, tin rao hết hạn sau ${Math.round(c.LISTING_TTL_MS / st.DAY)} ngày. Tối đa ${c.MAX_LISTINGS} lệnh chờ mỗi người.`,
            '• Chủ dự án không được bán cổ phần. Cổ đông vẫn nhận cổ tức khi cổ phần đang rao.',
            `• Cần câu cấp ${c.MARKET_MIN_ROD}+ mới mua bán trên chợ, và tối đa ${c.INVESTOR_MAX_PCT}% cổ phần mỗi dự án (tính cả lệnh đang chờ).`,
            '• Dự án đóng băng vẫn bán được, nhưng **rủi ro phá sản cao**.',
            '',
            ...F.helpLines(),
        ].join('\n').slice(0, 4000));
}

// ---------- bảng thị trường ----------
function tabRow(tab, withRefresh) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('cp:tab:players').setLabel('Dự án người chơi').setStyle(tab === 'players' ? ButtonStyle.Primary : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('cp:tab:bots').setLabel('Dự án do bot chạy').setStyle(tab === 'bots' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    );
    if (withRefresh) row.addComponents(new ButtonBuilder().setCustomId('cp:rl:bots').setLabel('Làm mới').setStyle(ButtonStyle.Secondary));
    return row;
}

function boardLine(r) {
    const s = r.s;
    const head = `**#${s.id} ${cut(s.name, 40)}**`;
    const mine = r.mine ? ` · bạn giữ **${r.mine}** cp` : '';
    if (s.status === 'funding') {
        return `${head} 🟡 gọi vốn ${s.sold_shares}/${num(st.cfg.SHARES)} cp · ${num(s.goal / st.cfg.SHARES)}/cp${mine}\n└ \`ecp mua ${s.id} <số>\` để góp vốn`;
    }
    const ask = r.ask ? `bán từ **${num(r.ask.price)}** (${num(r.ask.shares)} cp)` : 'chưa có tin rao';
    return `${head} ${s.status === 'frozen' ? '🧊' : '🟢'} **${num(r.price)}** ${arrow(r.change)} ${pct(r.change)} · neo ${num(r.anchor)}${mine}\n└ ${ask}`;
}

function playersBoard(uid, page) {
    const b = st.marketBoard(uid);
    if (!b.rows.length) {
        return { page: 0, payload: { content: 'Chưa có dự án nào của người chơi. Lập dự án bằng lệnh `estartup`.', embeds: [], components: [tabRow('players')], files: [] } };
    }
    const pages = Math.max(1, Math.ceil(b.rows.length / PER_PAGE));
    const p = Math.min(Math.max(0, page), pages - 1);
    const rows = b.rows.slice(p * PER_PAGE, p * PER_PAGE + PER_PAGE);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('📈 Dự án của người chơi').setDescription(rows.map(boardLine).join('\n\n'));
    const foot = [`Trang ${p + 1}/${pages}`];
    if (b.index != null) foot.push(`Chỉ số thị trường: ${b.index.toFixed(1).replace('.', ',')} (100 = giá gốc lúc gọi vốn)`);
    foot.push('ecp help để xem luật');
    embed.setFooter({ text: foot.join(' · ') });
    if (b.orders.length) {
        embed.addFields({
            name: `Lệnh chờ của bạn (${b.orders.length})`,
            value: b.orders.slice(0, 8).map((o) => `${o.kind === 'bid' ? '🟢 mua' : '🔴 bán'} ${num(o.shares)} cp **#${o.startup_id}** giá ${num(o.price)}`).join('\n').slice(0, 1024),
        });
    }
    const nav = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`cp:pg:${p - 1}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(p === 0),
        new ButtonBuilder().setCustomId('cp:noop').setLabel(`${p + 1}/${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
        new ButtonBuilder().setCustomId(`cp:pg:${p + 1}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(p >= pages - 1),
        new ButtonBuilder().setCustomId(`cp:pg:${p}`).setLabel('Làm mới').setStyle(ButtonStyle.Secondary),
    );
    const menu = new StringSelectMenuBuilder().setCustomId('cp:sel').setPlaceholder('Chọn dự án để xem biểu đồ…').addOptions(rows.map((r) => ({
        label: cut(`#${r.s.id} ${r.s.name}`, 100),
        description: cut(r.s.status === 'funding' ? `Đang gọi vốn ${r.s.sold_shares}/${num(st.cfg.SHARES)} cổ phần` : `${num(r.price)} ${arrow(r.change)} ${pct(r.change)}${r.s.status === 'frozen' ? ' · đóng băng' : ''}`, 100),
        value: String(r.s.id),
    })));
    return { page: p, payload: { content: '', embeds: [embed], components: [tabRow('players'), nav, new ActionRowBuilder().addComponents(menu)], files: [] } };
}

function botsBoard(uid) {
    const b = F.botBoard(uid);
    const menu = new StringSelectMenuBuilder().setCustomId('qu:sel').setPlaceholder('Chọn dự án để xem biểu đồ…').addOptions(b.options);
    return { page: 0, payload: { content: '', embeds: [b.embed], components: [tabRow('bots', true), new ActionRowBuilder().addComponents(menu)], files: [] } };
}
const boardPayload = (uid, tab, page) => (tab === 'bots' ? botsBoard(uid) : playersBoard(uid, page));

// ---------- màn hình một dự án của người chơi ----------
const STATUS_TEXT = {
    funding: '🟡 Đang gọi vốn', active: '🟢 Đang hoạt động', frozen: '🧊 Đóng băng (lỗ nặng)',
    closed: '✅ Đã kết thúc', bankrupt: '💥 Phá sản', failed: '❌ Gọi vốn thất bại', cancelled: '🚫 Đã hủy',
};

function projectPayload(uid, id, { fresh = false } = {}) {
    const d = st.chartData(id, uid);
    if (!d) return { error: 'Không có dự án này.' };
    const s = d.s;
    const order = st.marketBoard(uid).rows.map((r) => r.s.id);
    const at = order.indexOf(id);
    const prev = at >= 0 && order.length > 1 ? order[(at - 1 + order.length) % order.length] : id;
    const next = at >= 0 && order.length > 1 ? order[(at + 1) % order.length] : id;
    const mine = d.mine;
    const lines = [];
    const embed = new EmbedBuilder().setColor(s.status === 'frozen' ? 0x3498db : COLOR).setTitle(`#${s.id} ${cut(s.name, 80)}`);
    const files = [];

    if (s.status === 'funding') {
        lines.push(
            `${STATUS_TEXT.funding} · Chủ: <@${s.owner_id}>`,
            `Đã bán **${s.sold_shares}/${num(st.cfg.SHARES)}** cổ phần · giá 1 cổ phần **${eira(s.goal / st.cfg.SHARES)}**`,
            `Đóng gọi vốn <t:${Math.floor(s.fund_ends / 1000)}:R>. Đủ vốn mới chạy, không đủ thì hoàn tiền.`,
        );
    } else if (!d.live && !s.mkt_price) {
        lines.push(`${STATUS_TEXT[s.status] || s.status} · Chủ: <@${s.owner_id}>`);   // chưa từng chạy nên không có biểu đồ
    } else {
        const chg = (s.ref_price ? d.price / s.ref_price : 1) - 1;
        lines.push(`${STATUS_TEXT[s.status] || s.status} · Chủ: <@${s.owner_id}>`);
        if (d.live) {
            lines.push(`Giá **${num(d.price)}** ${arrow(chg)} ${pct(chg)} so với hôm qua · neo ${num(d.band.anchor)} · khung ${num(d.band.lo)}–${num(d.band.hi)}`);
            if (s.offer_left > 0) lines.push(`📣 Đang phát hành thêm **${num(s.offer_left)}** cổ phần giá ${num(s.offer_price)} · \`estartup muathem ${s.id} <số>\``);
            if (st.isShip(s)) {
                const last = s.trips ? `${s.last_result >= 0 ? 'thắng +' : 'thua −'}${num(Math.abs(s.last_result))}` : 'chưa có';
                lines.push(`⛵ Thương thuyền ${st.SHIP.ROUTES[s.fam].title} · chuyến vừa rồi: **${last}** · thắng ${num(s.wins)}/${num(s.trips)} chuyến`);
            } else if (s.status === 'active') lines.push(`🏭 Bán ${MAT[s.fam][0]} ${M.matName(s.fam, 1)} giá **${num(s.price)}**/món (${cmpBot(s.price)}), còn **${num(s.stock)}** món · nút **Mua hàng** hoặc \`ecp hang ${s.id} <số>\``);
        }
        const name = `chart-${s.id}-${Math.floor(Date.now() / 1000)}.png`;
        files.push(new AttachmentBuilder(renderChart(d, { fresh }), { name }));
        embed.setImage(`attachment://${name}`);
        embed.setFooter({ text: 'Biểu đồ giữ trong 60 giây, bấm Làm mới để vẽ lại' });
    }
    if (mine.shares || mine.pendingBuy) {
        const bits = [];
        if (mine.locked) bits.push(`khóa ${mine.locked}`);
        if (mine.listed) bits.push(`đang rao ${mine.listed}`);
        if (mine.pendingBuy) bits.push(`đang chờ mua ${mine.pendingBuy}`);
        lines.push(`Bạn giữ **${mine.shares}** cổ phần${bits.length ? ` (${bits.join(' · ')})` : ''}`);
    }
    if (mine.orders.length) lines.push(`Lệnh chờ của bạn: ${mine.orders.map((o) => `${o.kind === 'bid' ? 'mua' : 'bán'} ${num(o.shares)} @ ${num(o.price)}`).join(' · ')}`);
    embed.setDescription(lines.join('\n'));

    const btn = (cid, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(cid).setLabel(label).setStyle(style);
    // ◀ ▶ có mã riêng (gp / gn): chỉ có một dự án thì prev = next, dùng chung mã sẽ bị Discord từ chối vì trùng customId
    const navBtn = (cid, label) => btn(cid, label).setDisabled(order.length <= 1);
    const rowsC = [];
    if (s.status === 'funding') {
        rowsC.push(new ActionRowBuilder().addComponents(
            navBtn(`cp:gp:${prev}`, '◀'), btn(`cp:buy:${id}`, 'Góp vốn', ButtonStyle.Success), navBtn(`cp:gn:${next}`, '▶'), btn('cp:back', 'Về bảng'),
        ));
    } else if (d.live) {
        rowsC.push(new ActionRowBuilder().addComponents(
            navBtn(`cp:gp:${prev}`, '◀'), btn(`cp:buy:${id}`, 'Mua', ButtonStyle.Success), btn(`cp:sell:${id}`, 'Bán', ButtonStyle.Danger),
            navBtn(`cp:gn:${next}`, '▶'), btn('cp:back', 'Về bảng'),
        ));
        const second = [btn(`cp:cancel:${id}`, 'Hủy lệnh của tôi')];
        if (s.status === 'active' && !st.isShip(s)) second.push(btn(`cp:goods:${id}`, 'Mua hàng', ButtonStyle.Primary));
        second.push(btn(`cp:rp:${id}`, 'Làm mới'));
        rowsC.push(new ActionRowBuilder().addComponents(second));
    } else {
        rowsC.push(new ActionRowBuilder().addComponents(btn('cp:back', 'Về bảng'), btn(`cp:rp:${id}`, 'Làm mới')));
    }
    return { d, payload: { content: '', embeds: [embed], components: rowsC, files } };
}

// ---------- hộp thoại ----------
function orderModal(kind, d, modalId) {
    const s = d.s;
    const funding = s.status === 'funding';
    const title = cut(`${funding ? 'Góp vốn' : kind === 'buy' ? 'Mua' : 'Bán'} #${s.id} ${s.name}`, 45);
    const modal = new ModalBuilder().setCustomId(modalId).setTitle(title);
    modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('shares').setLabel('Số cổ phần').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(5)
            .setPlaceholder(funding ? `Còn ${num(st.cfg.SHARES - s.sold_shares)} cổ phần` : 'Ví dụ: 50'),
    ));
    if (!funding) {
        const hint = d.band ? `Khung hôm nay: ${num(d.band.lo)} đến ${num(d.band.hi)}` : '';
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('price')
                .setLabel(kind === 'buy' ? 'Giá mỗi cổ phần (bỏ trống = giá rẻ nhất)' : 'Giá mỗi cổ phần (bỏ trống = giá thị trường)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(8).setPlaceholder(hint),
        ));
    }
    return modal;
}
function goodsModal(d, modalId) {
    const s = d.s;
    return new ModalBuilder().setCustomId(modalId).setTitle(cut(`Mua hàng #${s.id} ${s.name}`, 45)).addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('qty').setLabel(`Số lượng muốn mua (${num(s.price)}/món)`).setStyle(TextInputStyle.Short)
                .setRequired(true).setMinLength(1).setMaxLength(4).setPlaceholder(`Còn ${num(s.stock)} món, tối đa ${num(st.cfg.MAX_BUY)} mỗi lần`),
        ),
    );
}

// ---------- xử lý đặt lệnh (dùng chung cho hộp thoại và lệnh gõ) ----------
// Trả về { text } hoặc { quote } khi cần người dùng xác nhận báo giá
function doBuy(uid, id, n, price) {
    const v = st.getView(id);
    if (!v) return { text: 'Không có dự án này.' };
    if (v.status === 'funding') {
        const r = st.invest(uid, id, n);
        if (r.ok) {
            const tail = r.launched ? `\n🎉 Dự án **${r.s.name}** đã đủ vốn và **bắt đầu hoạt động**!` : `\nCòn ${num(st.cfg.SHARES - r.s.sold_shares)} cổ phần.`;
            return { text: `✅ Đã góp **${n}** cổ phần (${eira(r.cost)}) vào **${r.s.name}**. Bạn đang giữ ${r.have}/${num(st.cfg.SHARES)} cổ phần.${tail}` };
        }
        const why = {
            notfunding: 'Dự án này không còn gọi vốn.', qty: 'Số cổ phần phải là số nguyên từ 1 trở lên.', full: `Chỉ còn **${r.remaining}** cổ phần.`,
            cap: `Tối đa ${r.cap} cổ phần một dự án (bạn đang giữ ${r.have}).`, money: `Bạn cần **${num(r.cost)}** Eira.`,
        }[r.reason];
        return { text: why || 'Không góp vốn được.' };
    }
    if (price !== null) {
        const r = st.placeBid(uid, id, n, price);
        return { text: r.ok ? bidText(r) : marketError(r) };
    }
    const q = st.marketBuy(uid, id, n, { dryRun: true });
    if (!q.ok) return { text: marketError(q) };
    return { quote: { v, q, n } };
}
function doSell(uid, id, n, price) {
    const r = st.listShares(uid, id, n, price);
    return { text: r.ok ? askText(r) : marketError(r) };
}

// Hỏi xác nhận trước khi mua theo báo giá. `send` gửi tin nhắn (trả về tin nhắn có thể chờ nút bấm).
async function confirmAndBuy(send, uid, id, quote) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('cp:yes').setLabel('Mua').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('cp:no').setLabel('Hủy').setStyle(ButtonStyle.Secondary),
    );
    const sent = await send({ embeds: [quoteEmbed(quote.v, quote.q)], components: [row] });
    let click;
    try {
        click = await sent.awaitMessageComponent({ componentType: ComponentType.Button, time: 30_000, filter: (i) => i.user.id === uid });
    } catch {
        sent.edit({ content: '⌛ Hết thời gian, chưa mua gì.', embeds: [], components: [] }).catch(() => {});
        return null;
    }
    if (click.customId !== 'cp:yes') { await click.update({ content: 'Đã hủy.', embeds: [], components: [] }).catch(() => {}); return null; }
    // chốt giá tối đa đã thấy: tin rao đổi giá giữa chừng thì từ chối, không trừ tiền
    const r = st.marketBuy(uid, id, quote.n, { maxPrice: quote.q.worst });
    const text = r.ok
        ? `✅ Đã mua **${num(r.n)}** cổ phần **${quote.v.name}** với ${eira(r.total)}. Bạn đang giữ ${r.have}/${num(quote.v.shares)} cổ phần.`
        : `${marketError(r)}\nTin rao vừa thay đổi, hãy thử lại để xem giá mới.`;
    await click.update({ content: text, embeds: [], components: [] }).catch(() => {});
    return r;
}

// ---------- phiên làm việc có nút bấm ----------
async function startSession(msg, first) {
    const uid = msg.author.id;
    const state = { tab: first.tab || 'players', page: 0 };
    let init;
    if (first.fund) { init = F.fundPayload(uid, first.fund); if (init.error) return msg.reply(init.error); state.tab = 'bots'; }
    else if (first.id) { init = projectPayload(uid, first.id); if (init.error) return msg.reply(init.error); }
    else { init = boardPayload(uid, state.tab, 0); state.page = init.page; }
    const sent = await msg.reply(init.payload);
    if (!init.payload.components.length) return sent;
    const collector = sent.createMessageComponentCollector({
        time: SESSION_MS,
        filter: (i) => {
            if (i.user.id === uid) return true;
            i.reply({ content: 'Đây không phải lệnh của bạn nhé! Gõ `ecp` để có bảng riêng.', flags: EPH }).catch(() => {});
            return false;
        },
    });
    const show = (i, built) => i.update({ ...built.payload, attachments: [] });
    const showBoard = (i) => { const b = boardPayload(uid, state.tab, state.page); state.page = b.page; return show(i, b); };
    const showProject = async (i, id, opts) => {
        const p = projectPayload(uid, id, opts);
        if (p.error) return i.reply({ content: p.error, flags: EPH });
        return show(i, p);
    };
    const showFund = async (i, key, opts) => {
        const p = F.fundPayload(uid, key, opts);
        if (p.error) return i.reply({ content: p.error, flags: EPH });
        return show(i, p);
    };

    async function handleOrder(i, kind, id) {
        const d = st.chartData(id, uid);
        if (!d) return i.reply({ content: 'Không có dự án này.', flags: EPH });
        if (d.s.status === 'funding' && kind === 'sell') return i.reply({ content: 'Dự án đang gọi vốn nên chưa bán lại được.', flags: EPH });
        const modalId = `cp:m:${kind}:${id}:${i.id}`;
        await i.showModal(orderModal(kind, d, modalId));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const n = parseField(m.fields.getTextInputValue('shares'));
        let price = null;
        try { price = parseField(m.fields.getTextInputValue('price')); } catch { price = null; }
        await m.deferUpdate();
        if (n === null || Number.isNaN(n) || n < 1) return m.followUp({ content: 'Số cổ phần phải là số nguyên từ 1 trở lên. Bấm nút để thử lại.', flags: EPH });
        if (Number.isNaN(price)) return m.followUp({ content: 'Giá phải là số nguyên. Bấm nút để thử lại.', flags: EPH });
        const refresh = async () => {
            const np = projectPayload(uid, id, { fresh: true });
            if (!np.error) await m.editReply({ ...np.payload, attachments: [] }).catch(() => {});
        };
        const res = kind === 'buy' ? doBuy(uid, id, n, price) : doSell(uid, id, n, price);
        if (res.quote) {
            await confirmAndBuy((body) => m.followUp({ ...body, flags: EPH }), uid, id, res.quote);
            return refresh();
        }
        await m.followUp({ content: res.text, flags: EPH });
        return refresh();
    }

    async function handleGoods(i, id) {
        const d = st.chartData(id, uid);
        if (!d) return i.reply({ content: 'Không có dự án này.', flags: EPH });
        if (st.isShip(d.s)) return i.reply({ content: goodsError({ reason: 'noshop' }), flags: EPH });
        if (d.s.status !== 'active') return i.reply({ content: goodsError({ reason: 'notactive' }), flags: EPH });
        const modalId = `cp:m:goods:${id}:${i.id}`;
        await i.showModal(goodsModal(d, modalId));
        const m = await i.awaitModalSubmit({ time: 120_000, filter: (x) => x.customId === modalId && x.user.id === uid }).catch(() => null);
        if (!m) return null;
        const qty = parseField(m.fields.getTextInputValue('qty'));
        await m.deferUpdate();
        if (qty === null || Number.isNaN(qty) || qty < 1) return m.followUp({ content: goodsError({ reason: 'qty' }), flags: EPH });
        const r = st.buy(uid, id, qty);
        const np = projectPayload(uid, id, { fresh: true });
        if (!np.error) await m.editReply({ ...np.payload, attachments: [] }).catch(() => {});
        return m.followUp({ content: r.ok ? goodsText(r) : goodsError(r), flags: EPH });
    }

    async function handleFund(i, action, arg) {
        if (action === 'sel') return showFund(i, i.values[0]);
        if (action === 'go') return showFund(i, arg);
        if (action === 'rf') return showFund(i, arg, { fresh: true });
        if (action === 'back') { state.tab = 'bots'; return showBoard(i); }
        if (action === 'all') {
            const r = B.sellShares(uid, arg, null);
            const p = F.fundPayload(uid, arg, { fresh: true });
            await show(i, p.error ? boardPayload(uid, 'bots', 0) : p);
            return i.followUp({ content: r.ok ? F.sellText(r) : F.errorText(r), flags: EPH });
        }
        if (action === 'buy' || action === 'sell') return F.handleOrder(i, action, arg, uid);
        return null;
    }

    collector.on('collect', async (i) => {
        try {
            const [ns, action, arg] = i.customId.split(':');
            if (ns === 'qu') return await handleFund(i, action, arg);
            if (action === 'tab') { state.tab = arg === 'bots' ? 'bots' : 'players'; state.page = 0; return await showBoard(i); }
            if (action === 'rl') { if (arg === 'bots' || arg === 'players') state.tab = arg; return await showBoard(i); }
            if (action === 'noop') return await i.deferUpdate();
            if (action === 'pg') { state.tab = 'players'; state.page = Number(arg); return await showBoard(i); }
            if (action === 'back') { state.tab = 'players'; return await showBoard(i); }
            if (action === 'sel') return await showProject(i, Number(i.values[0]));
            if (action === 'go' || action === 'gp' || action === 'gn') return await showProject(i, Number(arg));
            if (action === 'rp') return await showProject(i, Number(arg), { fresh: true });
            if (action === 'cancel') {
                const r = st.cancelOrders(uid, Number(arg));
                const p = projectPayload(uid, Number(arg), { fresh: true });
                await show(i, p.error ? boardPayload(uid, 'players', state.page) : p);
                return await i.followUp({
                    content: r.ok ? `🗑️ Đã rút ${r.count} lệnh chờ${r.refund ? `, hoàn ${eira(r.refund)} tiền ký quỹ` : ''}.` : 'Bạn không có lệnh chờ nào ở dự án này.',
                    flags: EPH,
                });
            }
            if (action === 'buy' || action === 'sell') return await handleOrder(i, action, Number(arg));
            if (action === 'goods') return await handleGoods(i, Number(arg));
            return null;
        } catch (e) {
            console.error('[ecp] lỗi khi xử lý nút', e);
            const body = { content: 'Có lỗi khi xử lý, thử lại nhé.', flags: EPH };
            if (i.deferred || i.replied) i.followUp(body).catch(() => {}); else i.reply(body).catch(() => {});
            return null;
        }
    });
    collector.on('end', () => { sent.edit({ components: [] }).catch(() => {}); });
    return sent;
}

// ---------- lệnh gõ tay ----------
async function cmdBuy(msg, args) {
    const uid = msg.author.id;
    const t = parseTarget(args);
    const tg = resolveTarget(t.projTokens);
    if (tg.error) return msg.reply(tg.error);
    if (!t.hasN || Number.isNaN(t.n)) return msg.reply('Cách dùng: `ecp mua <dự án> <số cổ phần> [giá]`');
    if (t.price !== null && Number.isNaN(t.price)) return msg.reply('Giá phải là số nguyên.');
    if (tg.kind === 'fund') {
        if (t.price !== null) return msg.reply('Dự án do bot chạy mua ở giá hiện tại, không đặt giá được. Gõ `ecp mua <dự án> <số>`.');
        const r = B.buyShares(uid, tg.key, t.n);
        return msg.reply(r.ok ? F.buyText(r) : F.errorText(r));
    }
    const res = doBuy(uid, tg.id, t.n, t.price);
    if (!res.quote) return msg.reply(res.text);
    await confirmAndBuy((body) => msg.reply(body), uid, tg.id, res.quote);
    return null;
}

async function cmdSell(msg, args) {
    const uid = msg.author.id;
    const t = parseTarget(args);
    const tg = resolveTarget(t.projTokens);
    if (tg.error) return msg.reply(tg.error);
    if (t.hasN && Number.isNaN(t.n)) return msg.reply('Số cổ phần phải là số nguyên.');
    if (t.price !== null && Number.isNaN(t.price)) return msg.reply('Giá phải là số nguyên.');
    if (tg.kind === 'fund') {
        if (t.price !== null) return msg.reply('Dự án do bot chạy bán ở giá hiện tại, không đặt giá được. Gõ `ecp ban <dự án> [số]`.');
        const r = B.sellShares(uid, tg.key, t.hasN ? t.n : null);
        return msg.reply(r.ok ? F.sellText(r) : F.errorText(r));
    }
    if (!t.hasN) return msg.reply('Cách dùng: `ecp ban <dự án> <số cổ phần> [giá]`');
    return msg.reply(doSell(uid, tg.id, t.n, t.price).text);
}

async function cmdCancel(msg, args) {
    const tg = resolveTarget(args);
    if (tg.error) return msg.reply(tg.error);
    if (tg.kind === 'fund') return msg.reply('Dự án do bot chạy mua bán thẳng với bot nên không có lệnh chờ để rút.');
    const r = st.cancelOrders(msg.author.id, tg.id);
    return msg.reply(r.ok
        ? `🗑️ Đã rút ${r.count} lệnh chờ ở dự án #${tg.id}${r.refund ? `, hoàn ${eira(r.refund)} tiền ký quỹ` : ''}.`
        : 'Bạn không có lệnh chờ nào ở dự án này.');
}

async function cmdGoods(msg, args) {
    const t = parseTarget(args);
    const tg = resolveTarget(t.projTokens);
    if (tg.error) return msg.reply(tg.error);
    if (tg.kind === 'fund') return msg.reply('Dự án do bot chạy không bán hàng. Mua hàng từ xưởng của người chơi: `ecp hang <số dự án> <số lượng>`.');
    if (!t.hasN || Number.isNaN(t.n)) return msg.reply('Cách dùng: `ecp hang <dự án> <số lượng>`');
    const r = st.buy(msg.author.id, tg.id, t.n);
    return msg.reply(r.ok ? goodsText(r) : goodsError(r));
}

module.exports = {
    name: 'cophieu',
    aliases: ['cp'],
    description: 'Cổ phiếu: bảng thị trường, biểu đồ giá, mua bán cổ phần dự án của người chơi và dự án do bot chạy',
    // opts.tab = 'bots' khi gọi từ lối tắt `equy`
    async run(msg, args, opts = {}) {
        // Thông báo chờ (bán được cổ phần, lệnh mua khớp, chia cổ tức, đóng băng, phá sản...) hiện ra trước khi làm lệnh
        const n = st.takeNotices(msg.author.id, 8);
        if (n.texts.length) {
            const body = n.texts.map((t) => `• ${t}`).join('\n').slice(0, 1900);
            await msg.reply(`🔔 **Thông báo**\n${body}${n.left ? `\n… còn ${n.left} thông báo nữa (gõ lệnh lần nữa để xem tiếp).` : ''}`).catch(() => {});
        }
        const sub = M.norm(args[0]);
        if (!sub) return startSession(msg, { tab: opts.tab || 'players' });
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (sub === 'mua' || sub === 'buy') return cmdBuy(msg, args.slice(1));
        if (sub === 'ban' || sub === 'sell') return cmdSell(msg, args.slice(1));
        if (sub === 'huy' || sub === 'rut' || sub === 'cancel') return cmdCancel(msg, args.slice(1));
        if (sub === 'hang' || sub === 'goods') return cmdGoods(msg, args.slice(1));
        const tg = resolveTarget(args);
        if (tg.error) return msg.reply(tg.error);
        return startSession(msg, tg.kind === 'fund' ? { fund: tg.key } : { id: tg.id });
    },
};