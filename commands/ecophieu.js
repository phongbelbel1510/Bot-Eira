// commands/ecophieu.js: CỔ PHIẾU. Gõ `ecophieu` (hoặc `ecp`) để xem bảng thị trường.
//   ecp                     bảng thị trường
//   ecp mua <dự án> <số> [giá tối đa]   mua cổ phần (dự án đang gọi vốn: góp vốn; đang chạy: mua lại từ tin rao rẻ nhất)
//   ecp ban <dự án> <số> [giá]          rao bán cổ phần (bỏ trống giá thì theo giá thị trường)
//   ecp huy <dự án>                     rút các tin rao của bạn ở dự án đó
// <dự án> là số (vd 3 hoặc #3) hoặc tên (gõ không dấu, không cần đủ). Luật nằm ở utils/startup.js (khối CHỢ CỔ PHẦN).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const st = require('../utils/startup');
const M = require('../data/materials');
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const COLOR = 0x2980b9;
const pct = (x) => `${(Math.abs(x) * 100).toFixed(1).replace('.', ',')}%`;
const parseCount = (t) => (/^\d+$/.test(String(t || '')) ? Number(t) : NaN);

// ---------- tìm dự án theo số hoặc tên ----------
// Trả về { id } hoặc { error: 'thông báo' }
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

// args = [dự án..., số?, giá?]. Dạng `3 50 1100` (số trước) hoặc `Tên Dự Án 50 1100` (lấy tối đa 2 số ở cuối)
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

// ---------- nút xác nhận ----------
async function confirm(msg, embed, label) {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('cp:yes').setLabel(label).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('cp:no').setLabel('Hủy').setStyle(ButtonStyle.Secondary),
    );
    const sent = await msg.reply({ embeds: [embed], components: [row] });
    try {
        const click = await sent.awaitMessageComponent({
            componentType: ComponentType.Button,
            time: 30_000,
            filter: (i) => {
                if (i.user.id === msg.author.id) return true;
                i.reply({ content: 'Đây không phải lệnh của bạn nhé!', ephemeral: true }).catch(() => {});
                return false;
            },
        });
        return { click, yes: click.customId === 'cp:yes' };
    } catch {
        sent.edit({ content: '⌛ Hết thời gian, chưa mua gì.', embeds: [], components: [] }).catch(() => {});
        return null;
    }
}
const finish = (click, content) => click.update({ content, embeds: [], components: [] }).catch(() => {});

// ---------- lỗi ----------
function marketError(r) {
    switch (r.reason) {
        case 'none': return 'Không có dự án này.';
        case 'notmarket': return 'Dự án này không mở mua bán cổ phần (chưa chạy hoặc đã đóng).';
        case 'level': return `Cần câu phải đạt **cấp ${r.need}** mới mua bán cổ phần trên chợ được.`;
        case 'qty': return 'Số cổ phần phải là số nguyên từ 1 trở lên.';
        case 'cap': return `Mỗi người chỉ được nắm tối đa **${r.cap}** cổ phần một dự án (bạn đang giữ ${r.have}).`;
        case 'depth': return r.available
            ? `Chỉ có **${r.available}** cổ phần đang rao trong khung giá hợp lệ (và đúng mức giá tối đa nếu bạn đặt).`
            : 'Chưa có ai rao bán trong khung giá hợp lệ. Bạn có thể thử lại sau.';
        case 'money': return `Bạn cần **${num(r.cost)}** Eira.`;
        case 'owner': return 'Chủ dự án không được bán cổ phần (khóa tới khi dự án kết thúc).';
        case 'avail': return `Bạn chỉ rao bán được **${r.available}** cổ phần ` +
            `(đang khóa ${r.locked} vì mới mua chưa đủ 24 giờ, đang rao ${r.listed}).`;
        case 'range': return `Giá hôm nay phải từ **${num(r.lo)}** đến **${num(r.hi)}** Eira mỗi cổ phần.`;
        case 'toomany': return `Bạn đang có ${r.max} tin rao. Gõ \`ecp huy <dự án>\` để rút bớt rồi rao tiếp.`;
        default: return 'Không thực hiện được.';
    }
}

// ---------- hướng dẫn ----------
function helpEmbed() {
    const c = st.cfg;
    return new EmbedBuilder().setColor(COLOR).setTitle('📈 Cổ phiếu')
        .setDescription([
            '`ecp` · bảng thị trường',
            '`ecp mua <dự án> <số cổ phần>` · mua (dự án đang gọi vốn thì góp vốn)',
            '`ecp ban <dự án> <số cổ phần>` · rao bán theo giá thị trường',
            '`ecp ban <dự án> <số> <giá>` · rao với giá bạn muốn',
            '`ecp huy <dự án>` · rút tin rao',
            '',
            '`<dự án>` là số (vd `3`) hoặc tên không dấu, gõ tắt cũng được (vd `dayeira`).',
            '',
            '**Luật**',
            `• Giá mỗi ngày chỉ lệch ±${c.DAY_BAND_PCT}% so với giá chốt hôm trước, và luôn trong ${c.ANCHOR_LO_PCT}–${c.ANCHOR_HI_PCT}% **giá neo** (giá trị sổ sách mỗi cổ phần).`,
            `• Người bán trả phí ${c.MARKET_FEE_PCT}% (bị đốt). Cổ phần mới mua bị khóa ${Math.round(c.LOCK_MS / st.HOUR)} giờ mới bán lại được.`,
            '• Chủ dự án không được bán cổ phần. Cổ đông vẫn nhận cổ tức khi cổ phần đang rao.',
            `• Cần câu cấp ${c.MARKET_MIN_ROD}+ mới mua bán trên chợ. Tối đa ${c.MAX_LISTINGS} tin rao, và ${c.INVESTOR_MAX_PCT}% cổ phần mỗi dự án.`,
            '• Dự án đóng băng vẫn bán được, nhưng **rủi ro phá sản cao**.',
        ].join('\n'));
}

// ---------- bảng thị trường ----------
function boardLine(r) {
    const s = r.s;
    const head = `**#${s.id} ${s.name}**`;
    const mine = r.mine ? ` · bạn giữ **${r.mine}** cp` : '';
    if (s.status === 'funding') {
        return `${head} 🟡 gọi vốn ${s.sold_shares}/${num(st.cfg.SHARES)} cp · ${num(s.goal / st.cfg.SHARES)}/cp${mine}\n└ \`ecp mua ${s.id} <số>\` để góp vốn`;
    }
    const arrow = r.change > 0.0005 ? '▲' : r.change < -0.0005 ? '▼' : '▬';
    const ask = r.ask ? `bán từ **${num(r.ask.price)}** (${num(r.ask.shares)} cp)` : 'chưa có tin rao';
    return `${head} ${s.status === 'frozen' ? '🧊' : '🟢'} **${num(r.price)}** ${arrow} ${pct(r.change)} · neo ${num(r.anchor)}${mine}\n└ ${ask}`;
}

async function cmdBoard(msg) {
    const b = st.marketBoard(msg.author.id);
    if (!b.rows.length) return msg.reply('Chưa có dự án nào. Lập dự án bằng `estartup tao ...` (gõ `estartup` để xem cách).');
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('📈 Thị trường cổ phiếu')
        .setDescription(b.rows.map(boardLine).join('\n\n'));
    if (b.index != null) embed.setFooter({ text: `Chỉ số thị trường: ${b.index.toFixed(1).replace('.', ',')} (100 = giá gốc lúc gọi vốn) · gõ ecp help để xem luật` });
    if (b.listings.length) {
        embed.addFields({
            name: 'Tin rao của bạn',
            value: b.listings.map((l) => `**#${l.startup_id}** ${l.name}: ${num(l.shares)} cp giá ${num(l.price)}`).join('\n').slice(0, 1024),
        });
    }
    return msg.reply({ embeds: [embed] });
}

// ---------- mua ----------
async function cmdBuy(msg, args) {
    const uid = msg.author.id;
    const t = parseTarget(args);
    const p = resolveProject(t.projTokens);
    if (p.error) return msg.reply(p.error);
    if (!t.hasN || Number.isNaN(t.n)) return msg.reply('Cách dùng: `ecp mua <dự án> <số cổ phần> [giá tối đa]`');
    if (t.price !== null && Number.isNaN(t.price)) return msg.reply('Giá tối đa phải là số nguyên.');

    const v = st.getView(p.id);
    if (!v) return msg.reply('Không có dự án này.');

    // Đang gọi vốn: góp vốn mua cổ phần gốc (giống `estartup gop`)
    if (v.status === 'funding') {
        const r = st.invest(uid, p.id, t.n);
        if (r.ok) {
            const tail = r.launched ? `\n🎉 Dự án **${r.s.name}** đã đủ vốn và **bắt đầu hoạt động**!` : `\nCòn ${num(st.cfg.SHARES - r.s.sold_shares)} cổ phần.`;
            return msg.reply(`✅ Đã góp **${t.n}** cổ phần (${eira(r.cost)}) vào **${r.s.name}**. Bạn đang giữ ${r.have}/${num(st.cfg.SHARES)} cổ phần.${tail}`);
        }
        const why = {
            notfunding: 'Dự án này không còn gọi vốn.',
            qty: 'Số cổ phần phải là số nguyên từ 1 trở lên.',
            full: `Chỉ còn **${r.remaining}** cổ phần.`,
            cap: `Tối đa ${r.cap} cổ phần một dự án (bạn đang giữ ${r.have}).`,
            money: `Bạn cần **${num(r.cost)}** Eira.`,
        }[r.reason];
        return msg.reply(why || 'Không góp vốn được.');
    }

    // Đang chạy / đóng băng: mua lại trên chợ
    const opts = t.price !== null ? { maxPrice: t.price } : {};
    if (t.price !== null) {   // có giá tối đa: mua luôn, không hỏi lại
        const r = st.marketBuy(uid, p.id, t.n, opts);
        if (!r.ok) return msg.reply(marketError(r));
        return msg.reply(`✅ Mua **${r.n}** cổ phần **${v.name}** với ${eira(r.total)} (trung bình ${num(Math.round(r.avg))}/cp). Cổ phần bị khóa ${Math.round(st.cfg.LOCK_MS / st.HOUR)} giờ trước khi bán lại.`);
    }
    const q = st.marketBuy(uid, p.id, t.n, { dryRun: true });
    if (!q.ok) return msg.reply(marketError(q));

    const byPrice = new Map();
    for (const f of q.fills) byPrice.set(f.price, (byPrice.get(f.price) || 0) + f.qty);
    const over = q.avg / q.anchor - 1;
    const embed = new EmbedBuilder().setColor(v.status === 'frozen' ? 0x3498db : COLOR).setTitle(`📈 Mua cổ phần ${v.name}`)
        .setDescription([
            [...byPrice].map(([price, qty]) => `• ${num(qty)} cp × ${num(price)}`).join('\n'),
            `**Tổng: ${eira(q.total)}** cho ${num(q.n)} cổ phần (trung bình ${num(Math.round(q.avg))}/cp)`,
            `Giá neo: ${num(q.anchor)} · khung hôm nay: ${num(q.band.lo)}–${num(q.band.hi)}`,
            over > 0.05 ? `⚠️ Giá trung bình **cao hơn giá neo ${pct(over)}**.` : '',
            v.status === 'frozen' ? '🧊 **Dự án đang đóng băng.** Nếu không được cứu kịp thì sẽ phá sản và bạn có thể mất vốn.' : '',
            `Cổ phần mua về bị khóa ${Math.round(st.cfg.LOCK_MS / st.HOUR)} giờ trước khi bán lại.`,
        ].filter(Boolean).join('\n'));
    const c = await confirm(msg, embed, 'Mua');
    if (!c) return;
    if (!c.yes) return finish(c.click, 'Đã hủy.');
    const r = st.marketBuy(uid, p.id, t.n, { maxPrice: q.worst });   // chốt giá tối đa đã thấy: chủ tin rao đổi giá thì từ chối, không trừ tiền
    if (!r.ok) return finish(c.click, `${marketError(r)}\nTin rao vừa thay đổi, gõ lại lệnh để xem giá mới.`);
    return finish(c.click, `✅ Đã mua **${r.n}** cổ phần **${v.name}** với ${eira(r.total)}. Bạn đang giữ ${r.have}/${num(st.cfg.SHARES)} cổ phần.`);
}

// ---------- bán ----------
async function cmdSell(msg, args) {
    const t = parseTarget(args);
    const p = resolveProject(t.projTokens);
    if (p.error) return msg.reply(p.error);
    if (!t.hasN || Number.isNaN(t.n)) return msg.reply('Cách dùng: `ecp ban <dự án> <số cổ phần> [giá]`');
    if (t.price !== null && Number.isNaN(t.price)) return msg.reply('Giá phải là số nguyên.');
    const r = st.listShares(msg.author.id, p.id, t.n, t.price);
    if (!r.ok) return msg.reply(marketError(r));
    const fee = st.cfg.MARKET_FEE_PCT;
    return msg.reply([
        `📤 Đã rao bán **${num(r.n)}** cổ phần **${r.s.name}** giá **${num(r.price)}**/cp ` +
            `(khung hôm nay ${num(r.band.lo)}–${num(r.band.hi)}, giá neo ${num(r.band.anchor)}).`,
        `Bán được sẽ trừ phí ${fee}%. Cổ phần đang rao vẫn nhận cổ tức. Rút tin: \`ecp huy ${p.id}\`.`,
        r.s.status === 'frozen' ? '🧊 Dự án đang đóng băng nên có thể khó tìm người mua.' : '',
    ].filter(Boolean).join('\n'));
}

async function cmdCancel(msg, args) {
    const p = resolveProject(args);
    if (p.error) return msg.reply(p.error);
    const r = st.cancelListings(msg.author.id, p.id);
    return msg.reply(r.ok ? `🗑️ Đã rút ${r.count} tin rao ở dự án #${p.id}.` : 'Bạn không có tin rao nào ở dự án này.');
}

module.exports = {
    name: 'cophieu',
    aliases: ['cp'],
    description: 'Cổ phiếu: xem thị trường, mua và rao bán cổ phần các dự án khởi nghiệp',
    async run(msg, args) {
        // Thông báo chờ (bán được cổ phần, chia cổ tức, đóng băng, phá sản...) hiện ra trước khi làm lệnh
        const n = st.takeNotices(msg.author.id, 8);
        if (n.texts.length) {
            const body = n.texts.map((t) => `• ${t}`).join('\n').slice(0, 1900);
            await msg.reply(`🔔 **Thông báo**\n${body}${n.left ? `\n… còn ${n.left} thông báo nữa (gõ lệnh lần nữa để xem tiếp).` : ''}`).catch(() => {});
        }
        const sub = M.norm(args[0]);
        if (!sub) return cmdBoard(msg);
        if (sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        if (sub === 'mua' || sub === 'buy') return cmdBuy(msg, args.slice(1));
        if (sub === 'ban' || sub === 'sell') return cmdSell(msg, args.slice(1));
        if (sub === 'huy' || sub === 'rut' || sub === 'cancel') return cmdCancel(msg, args.slice(1));
        return msg.reply('Lệnh con không đúng. Gõ `ecp help` để xem hướng dẫn.');
    },
};