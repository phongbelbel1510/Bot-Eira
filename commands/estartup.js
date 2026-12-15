// commands/estartup.js: KHỞI NGHIỆP. Gõ `estartup` (hoặc `ekn`) để xem hướng dẫn.
// Toàn bộ luật, công thức, cân bằng nằm ở utils/startup.js (cfg ở đầu file). File này chỉ lo phần hiển thị và đọc lệnh.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const st = require('../utils/startup');
const M = require('../data/materials');
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');
const { MAT } = require('../emojis');

const COLOR = 0x16a085;
const STATUS = {
    funding: '🟡 Đang gọi vốn',
    active: '🟢 Đang hoạt động',
    frozen: '🧊 Đóng băng (lỗ nặng)',
    closed: '✅ Đã kết thúc',
    bankrupt: '💥 Phá sản',
    failed: '❌ Gọi vốn thất bại',
    cancelled: '🚫 Đã hủy',
};

const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const pct = (x) => `${Math.round(x * 100)}%`;
const bar = (ratio, len = 10) => {
    const f = Math.max(0, Math.min(len, Math.round(ratio * len)));
    return '▰'.repeat(f) + '▱'.repeat(len - f);
};
const parseId = (t) => (/^#?\d+$/.test(String(t || '')) ? Number(String(t).replace('#', '')) : NaN);
const parseCount = (t) => (/^\d+$/.test(String(t || '')) ? Number(t) : NaN);
const unitLabel = (fam) => `${MAT[fam][0]} ${M.matName(fam, 1)}`;
const cmpBot = (price) => {
    const d = Math.round((1 - price / M.TIER1_PRICE) * 100);
    return d > 0 ? `rẻ hơn bot ${d}%` : 'bằng giá bot';
};

// ---------- hướng dẫn ----------
function helpEmbed() {
    const c = st.cfg;
    const [lo, hi] = st.priceRange();
    const [omin, omax] = st.ownerShareRange();
    return new EmbedBuilder().setColor(COLOR).setTitle('🚀 Khởi nghiệp')
        .setDescription([
            'Lập **dự án** gọi vốn từ mọi người. Hiện có loại **Xưởng**: sản xuất nguyên liệu bậc 1 và bán **rẻ hơn cửa hàng của bot**.',
            '',
            '**Lệnh**',
            '`estartup ds` · danh sách dự án',
            '`estartup xem <số>` · chi tiết một dự án',
            '`estartup tao <vốn> <nhóm> <cổ phần chủ giữ> <tên>` · lập dự án',
            '   vd: `estartup tao 1m day 300 Xưởng Dây Eira` (nhóm: `day` `luoi` `than` `phukien`)',
            '`estartup gop <số> <cổ phần>` · góp vốn mua cổ phần',
            '`estartup mua <số> <số lượng>` · mua hàng từ xưởng đang chạy',
            '`estartup gia <số> <giá>` · (chủ) đổi giá bán',
            '`estartup bom <số> <tiền>` · (chủ) bơm thêm vốn cứu dự án',
            '`estartup huy <số>` · (chủ) hủy khi còn đang gọi vốn',
            '`estartup cuatoi` · dự án bạn đang tham gia',
            '',
            '**Luật**',
            `• Mỗi dự án có **${num(c.SHARES)} cổ phần**, giá 1 cổ phần = vốn / ${num(c.SHARES)}. Vốn từ ${num(c.MIN_GOAL)} đến ${num(c.MAX_GOAL)} Eira, là bội của ${num(c.GOAL_STEP)}.`,
            `• Gọi vốn trong ${Math.round(c.FUND_MS / st.HOUR)} giờ. **Đủ vốn mới chạy**, không đủ thì hoàn tiền toàn bộ.`,
            `• Chủ cần cần câu **cấp ${c.MIN_ROD_LEVEL}+**, giữ ${omin}–${omax} cổ phần (khóa tới khi kết thúc), trả phí niêm yết ${Math.round(c.LIST_FEE_PCT * 100)}% (tối thiểu ${num(c.LIST_FEE_MIN)}). Mỗi người một dự án một lúc.`,
            `• Mỗi nhà đầu tư giữ tối đa ${c.INVESTOR_MAX_PCT}% một dự án.`,
            '• **Tiền góp nằm trong kho dự án**, chủ không rút ra được.',
            `• Xưởng bán giá ${num(lo)}–${num(hi)} Eira/món (bot bán ${num(M.TIER1_PRICE)}). Chạy ${Math.round(c.LIFE_MS / st.DAY)} ngày rồi tất toán.`,
            `• Chia cổ tức mỗi ${Math.round(c.PAYOUT_MS / st.HOUR)} giờ từ lợi nhuận (thuế ${Math.round(c.TAX * 100)}%).`,
            `• **Có thể lỗ:** hàng ế hao hụt, vận hành tốn phí. Giá trị còn dưới ${pct(c.FREEZE_RATIO)} vốn thì **đóng băng**; ` +
                `${Math.round(c.GRACE_MS / st.HOUR)} giờ không cứu thì **phá sản**. Bạn chỉ mất tối đa số đã góp, và vốn chủ gánh lỗ trước.`,
        ].join('\n'));
}

// ---------- lỗi ----------
function createError(r) {
    const c = st.cfg;
    switch (r.reason) {
        case 'level': return `Cần câu của bạn phải đạt **cấp ${r.need}** mới lập được dự án (hiện cấp ${r.level}).`;
        case 'name': return `Tên dự án dài ${c.NAME_MIN}–${c.NAME_MAX} ký tự, chỉ gồm chữ, số, dấu cách, dấu chấm, gạch ngang.`;
        case 'goal': return `Vốn gọi phải từ ${num(c.MIN_GOAL)} đến ${num(c.MAX_GOAL)} Eira và là bội của ${num(c.GOAL_STEP)}.`;
        case 'fam': return 'Nhóm vật liệu không đúng. Chọn một trong: `day`, `luoi`, `than`, `phukien`.';
        case 'oshares': return `Chủ phải giữ từ **${r.min}** đến **${r.max}** cổ phần.`;
        case 'busy': return `Bạn đang có dự án **#${r.id}** chưa kết thúc. Mỗi người chỉ làm một dự án một lúc.`;
        case 'dupname': return 'Đã có dự án đang chạy trùng tên này, chọn tên khác nhé.';
        case 'money': return `Bạn cần **${num(r.cost)}** Eira (vốn chủ ${num(r.stake)} + phí niêm yết ${num(r.fee)}).`;
        default: return 'Không lập được dự án.';
    }
}

// ---------- nút xác nhận ----------
async function confirm(msg, embed, label = 'Xác nhận') {
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('st:yes').setLabel(label).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('st:no').setLabel('Hủy').setStyle(ButtonStyle.Secondary),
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
        return { click, yes: click.customId === 'st:yes' };
    } catch {
        sent.edit({ components: [] }).catch(() => {});
        return null;
    }
}
const finish = (click, content) => click.update({ content, embeds: [], components: [] }).catch(() => {});

// ---------- các nhánh lệnh ----------
async function cmdCreate(msg, args) {
    const usage = 'Cách dùng: `estartup tao <vốn> <nhóm> <cổ phần chủ giữ> <tên>`\nVí dụ: `estartup tao 1m day 300 Xưởng Dây Eira`';
    if (args.length < 4) return msg.reply(usage);
    const { bet: goal, special } = parseBet(args[0], 0);
    const fam = M.findFamily(args[1]);
    const params = { name: args.slice(3).join(' '), goal: special ? NaN : goal, fam: fam?.key, ownerShares: parseCount(args[2]) };
    const pre = st.create(msg.author.id, params, Date.now(), { dryRun: true });
    if (!pre.ok) return msg.reply(createError(pre));

    const embed = new EmbedBuilder().setColor(COLOR).setTitle('🚀 Xác nhận lập dự án')
        .setDescription([
            `**${pre.name}** · Xưởng ${pre.family.title.toLowerCase()} (sản xuất ${unitLabel(pre.family.key)})`,
            `Vốn gọi: **${num(pre.goal)}** Eira = ${num(st.cfg.SHARES)} cổ phần × ${num(pre.price)}`,
            `Bạn giữ **${pre.shares}** cổ phần: ${eira(pre.stake)} (vào kho dự án, khóa tới khi kết thúc)`,
            `Phí niêm yết: ${eira(pre.fee)} (**không hoàn lại**)`,
            `**Tổng phải trả: ${eira(pre.total)}**`,
            '',
            `Gọi vốn trong ${Math.round(st.cfg.FUND_MS / st.HOUR)} giờ. Không đủ vốn thì mọi người được hoàn tiền (trừ phí niêm yết).`,
        ].join('\n'));
    const r = await confirm(msg, embed, 'Lập dự án');
    if (!r) return;
    if (!r.yes) return finish(r.click, 'Đã hủy.');
    const res = st.create(msg.author.id, params);
    if (!res.ok) return finish(r.click, createError(res));
    return finish(r.click, `🎉 Đã lập dự án **${res.name}** (#${res.id}). Mời mọi người góp vốn: \`estartup gop ${res.id} <số cổ phần>\`. ` +
        `Còn ${num(st.cfg.SHARES - res.shares)} cổ phần, đóng gọi vốn ${ts(res.fundEnds)}.`);
}

async function cmdList(msg) {
    const rows = st.listLive(15);
    if (!rows.length) return msg.reply('Chưa có dự án nào. Hãy là người đầu tiên: `estartup tao ...` (xem `estartup` để biết cách).');
    const lines = rows.map((s) => {
        const head = `**#${s.id} ${s.name}** · ${M.famOf(s.fam).title.toLowerCase()}`;
        if (s.status === 'funding') return `${head}\n└ ${STATUS.funding}: ${s.sold_shares}/${st.cfg.SHARES} cổ phần, ${num(s.goal / st.cfg.SHARES)}/cổ phần, đóng ${ts(s.fund_ends)}`;
        return `${head}\n└ ${STATUS[s.status]}: vốn ${num(s.goal)}, giá bán ${num(s.price)}, tồn ${num(s.stock)}, kết thúc ${ts(s.ends_at)}`;
    });
    return msg.reply({ embeds: [new EmbedBuilder().setColor(COLOR).setTitle('🏭 Dự án khởi nghiệp').setDescription(lines.join('\n\n'))] });
}

async function cmdView(msg, args) {
    const id = parseId(args[0]);
    if (Number.isNaN(id)) return msg.reply('Cách dùng: `estartup xem <số dự án>`');
    const v = st.getView(id);
    if (!v) return msg.reply('Không có dự án này.');

    const lines = [
        `${STATUS[v.status]} · Chủ: <@${v.owner_id}>`,
        `Xưởng ${M.famOf(v.fam).title.toLowerCase()} · sản xuất ${unitLabel(v.fam)}`,
        '',
    ];
    if (v.status === 'funding') {
        lines.push(
            `Đã bán **${v.sold_shares}/${num(st.cfg.SHARES)}** cổ phần (${eira(v.vault)} / ${eira(v.goal)})`,
            `Giá 1 cổ phần: **${eira(v.sharePrice)}** · còn ${num(st.cfg.SHARES - v.sold_shares)} cổ phần`,
            `Đóng gọi vốn ${ts(v.fund_ends)}. Góp vốn: \`estartup gop ${v.id} <số cổ phần>\``,
        );
    } else if (v.status === 'active' || v.status === 'frozen') {
        lines.push(
            `💰 Kho tiền: **${eira(v.vault)}**`,
            `📦 Hàng tồn: **${num(v.stock)}**/${num(v.stockMax)} · sản xuất tối đa ${num(v.perHour)}/giờ`,
            `🏷️ Giá bán: **${num(v.price)}**/món (${cmpBot(v.price)})`,
            `📊 Giá trị sổ sách: ${eira(v.book)} ${bar(v.health)} **${pct(v.health)}** vốn gốc`,
            `🧾 Đã bán ${num(v.sold_units)} món · doanh thu ${eira(v.earned)} · cổ tức đã chia ${eira(v.paid)}`,
            `⏳ Kết thúc ${ts(v.ends_at)}`,
        );
        if (v.status === 'active') lines.push(`Mua hàng: \`estartup mua ${v.id} <số lượng>\``);
        else lines.push(`⚠️ Sẽ **phá sản** ${ts(v.frozen_at + st.cfg.GRACE_MS)} nếu chủ không bơm vốn cứu (\`estartup bom ${v.id} <tiền>\`).`);
    } else {
        lines.push(`Đã đóng ${ts(v.closed_at)} · cổ tức đã chia ${eira(v.paid)} · đã bán ${num(v.sold_units)} món`);
    }

    const hs = v.holders.slice(0, 10).map((h) => {
        const mark = h.user_id === v.owner_id ? '👑 ' : '';
        return `${mark}<@${h.user_id}> · ${h.shares} cổ phần (${((h.shares / st.cfg.SHARES) * 100).toFixed(1)}%)`;
    });
    const embed = new EmbedBuilder().setColor(v.status === 'frozen' ? 0x3498db : COLOR).setTitle(`🏭 #${v.id} ${v.name}`).setDescription(lines.join('\n'));
    if (hs.length && v.holders.length) embed.addFields({ name: `Cổ đông (${v.holders.length})`, value: hs.join('\n') });
    return msg.reply({ embeds: [embed] });
}

async function cmdInvest(msg, args) {
    const id = parseId(args[0]), n = parseCount(args[1]);
    if (Number.isNaN(id) || Number.isNaN(n)) return msg.reply('Cách dùng: `estartup gop <số dự án> <số cổ phần>`');
    const r = st.invest(msg.author.id, id, n);
    if (r.ok) {
        const tail = r.launched
            ? `\n🎉 Dự án **${r.s.name}** đã đủ vốn và **bắt đầu hoạt động**!`
            : `\nCòn ${num(st.cfg.SHARES - r.s.sold_shares)} cổ phần.`;
        return msg.reply(`✅ Đã góp **${n}** cổ phần (${eira(r.cost)}) vào **${r.s.name}**. Bạn đang giữ ${r.have}/${num(st.cfg.SHARES)} cổ phần.${tail}`);
    }
    const why = {
        none: 'Không có dự án này.',
        notfunding: 'Dự án này không còn gọi vốn.',
        qty: 'Số cổ phần phải là số nguyên từ 1 trở lên.',
        full: `Chỉ còn **${r.remaining}** cổ phần.`,
        cap: r.owner ? `Chủ chỉ được nắm tối đa ${r.cap} cổ phần (bạn đang giữ ${r.have}).`
            : `Mỗi nhà đầu tư tối đa ${r.cap} cổ phần một dự án (bạn đang giữ ${r.have}).`,
        money: `Bạn cần **${num(r.cost)}** Eira.`,
    }[r.reason];
    return msg.reply(why || 'Không góp vốn được.');
}

async function cmdBuy(msg, args) {
    const id = parseId(args[0]), qty = parseCount(args[1]);
    if (Number.isNaN(id) || Number.isNaN(qty)) return msg.reply('Cách dùng: `estartup mua <số dự án> <số lượng>`');
    const r = st.buy(msg.author.id, id, qty);
    if (r.ok) {
        return msg.reply(`🛒 Mua **${num(r.qty)}** ${unitLabel(r.fam)} với ${eira(r.cost)} (${num(r.unit)}/món). ` +
            `Tiết kiệm **${num(r.saved)}** Eira so với cửa hàng bot.`);
    }
    const why = {
        none: 'Không có dự án này.',
        notactive: 'Dự án này hiện không bán hàng (chưa chạy, đã đóng hoặc đang đóng băng).',
        qty: 'Số lượng phải là số nguyên từ 1 trở lên.',
        max: `Mỗi lần mua tối đa ${num(r.max)} món.`,
        stock: `Xưởng chỉ còn **${num(r.stock)}** món trong kho.`,
        money: `Bạn cần **${num(r.cost)}** Eira.`,
    }[r.reason];
    return msg.reply(why || 'Không mua được.');
}

async function cmdPrice(msg, args) {
    const id = parseId(args[0]);
    const { bet: price } = parseBet(args[1], 0);
    if (Number.isNaN(id) || !Number.isFinite(price)) return msg.reply('Cách dùng: `estartup gia <số dự án> <giá mỗi món>`');
    const r = st.setPrice(msg.author.id, id, price);
    if (r.ok) return msg.reply(`🏷️ Đã đổi giá bán thành **${num(r.price)}** Eira/món (${cmpBot(r.price)}).`);
    const why = {
        none: 'Không có dự án này.',
        owner: 'Chỉ chủ dự án mới đổi được giá.',
        ended: 'Dự án đã kết thúc.',
        range: `Giá phải từ **${num(r.lo)}** đến **${num(r.hi)}** Eira (giá bot: ${num(M.TIER1_PRICE)}).`,
    }[r.reason];
    return msg.reply(why || 'Không đổi giá được.');
}

async function cmdTopUp(msg, args) {
    const id = parseId(args[0]);
    const { bet: amount, special } = parseBet(args[1], 0);
    if (Number.isNaN(id) || special || !Number.isSafeInteger(amount) || amount < 1) return msg.reply('Cách dùng: `estartup bom <số dự án> <số tiền>`');
    const v = st.getView(id);
    if (!v) return msg.reply('Không có dự án này.');
    if (v.owner_id !== msg.author.id) return msg.reply('Chỉ chủ dự án mới bơm vốn được.');
    if (v.status !== 'active' && v.status !== 'frozen') return msg.reply('Chỉ bơm vốn được cho dự án đang chạy hoặc đang đóng băng.');

    const embed = new EmbedBuilder().setColor(COLOR).setTitle('💉 Xác nhận bơm vốn')
        .setDescription([
            `Dự án **${v.name}** (#${v.id}) · hiện còn ${pct(v.health)} vốn gốc`,
            `Bơm thêm: **${eira(amount)}** vào kho dự án.`,
            '',
            '⚠️ Đây là tiền **tặng cho dự án**: không phát hành cổ phần mới, **không rút lại được**, chỉ quay về bạn qua cổ tức / tất toán theo phần cổ phần bạn nắm.',
            v.status === 'frozen' ? `Dự án chạy lại khi giá trị sổ sách đạt ${pct(st.cfg.RESUME_RATIO)} vốn gốc.` : '',
        ].filter(Boolean).join('\n'));
    const c = await confirm(msg, embed, 'Bơm vốn');
    if (!c) return;
    if (!c.yes) return finish(c.click, 'Đã hủy.');
    const r = st.topUp(msg.author.id, id, amount);
    if (!r.ok) {
        const why = { state: 'Dự án không còn chạy nữa.', money: 'Bạn không đủ tiền.', owner: 'Chỉ chủ dự án mới bơm vốn được.', none: 'Không có dự án này.' }[r.reason];
        return finish(c.click, why || 'Không bơm được.');
    }
    return finish(c.click, `💉 Đã bơm ${eira(r.amount)} vào dự án. Giá trị sổ sách: **${pct(r.ratio)}** vốn gốc.` +
        (r.resumed ? '\n🔥 Dự án đã **hoạt động trở lại**!' : ''));
}

async function cmdCancel(msg, args) {
    const id = parseId(args[0]);
    if (Number.isNaN(id)) return msg.reply('Cách dùng: `estartup huy <số dự án>`');
    const r = st.cancel(msg.author.id, id);
    if (r.ok) return msg.reply('🚫 Đã hủy dự án. Mọi người được hoàn tiền (phí niêm yết bạn đã trả không hoàn lại).');
    const why = {
        none: 'Không có dự án này.',
        owner: 'Chỉ chủ dự án mới hủy được.',
        notfunding: 'Chỉ hủy được khi dự án còn đang gọi vốn.',
    }[r.reason];
    return msg.reply(why || 'Không hủy được.');
}

async function cmdMine(msg) {
    const { live, past } = st.myStartups(msg.author.id);
    if (!live.length && !past.length) return msg.reply('Bạn chưa tham gia dự án nào. Xem `estartup ds` nhé.');
    const line = (s) => {
        const mine = `${s.my_shares} cổ phần (${((s.my_shares / st.cfg.SHARES) * 100).toFixed(1)}%)${s.owner_id === msg.author.id ? ' · 👑 chủ' : ''}`;
        const extra = s.status === 'active' || s.status === 'frozen'
            ? ` · trị giá ≈ ${eira(Math.floor((st.bookValue(s) * s.my_shares) / st.cfg.SHARES))}`
            : s.status === 'funding' ? ` · đã góp ${eira(s.my_shares * (s.goal / st.cfg.SHARES))}` : '';
        return `**#${s.id} ${s.name}** · ${STATUS[s.status]}\n└ ${mine}${extra}`;
    };
    const embed = new EmbedBuilder().setColor(COLOR).setTitle('📁 Dự án của bạn');
    if (live.length) embed.addFields({ name: 'Đang tham gia', value: live.map(line).join('\n\n').slice(0, 1024) });
    if (past.length) embed.addFields({ name: 'Đã kết thúc gần đây', value: past.map(line).join('\n\n').slice(0, 1024) });
    return msg.reply({ embeds: [embed] });
}

const SUBS = {
    ds: cmdList, list: cmdList, danhsach: cmdList,
    xem: cmdView, info: cmdView,
    tao: cmdCreate, lap: cmdCreate,
    gop: cmdInvest, dautu: cmdInvest,
    mua: cmdBuy, buy: cmdBuy,
    gia: cmdPrice, price: cmdPrice,
    bom: cmdTopUp, topup: cmdTopUp,
    huy: cmdCancel, cancel: cmdCancel,
    cuatoi: cmdMine, my: cmdMine,
};

module.exports = {
    name: 'startup',
    aliases: ['kn', 'khoinghiep'],
    description: 'Khởi nghiệp: gọi vốn lập dự án xưởng, góp vốn, mua hàng rẻ hơn bot',
    async run(msg, args) {
        // Thông báo chờ (chia cổ tức, đóng băng, phá sản...) hiện ra trước khi làm lệnh
        const n = st.takeNotices(msg.author.id, 8);
        if (n.texts.length) {
            const body = n.texts.map((t) => `• ${t}`).join('\n').slice(0, 1900);
            await msg.reply(`🔔 **Thông báo khởi nghiệp**\n${body}${n.left ? `\n… còn ${n.left} thông báo nữa (gõ lệnh lần nữa để xem tiếp).` : ''}`).catch(() => {});
        }
        const sub = M.norm(args[0]);
        if (!sub || sub === 'help' || sub === 'huongdan') return msg.reply({ embeds: [helpEmbed()] });
        const fn = SUBS[sub];
        if (!fn) return msg.reply('Lệnh con không đúng. Gõ `estartup` để xem hướng dẫn.');
        return fn(msg, args.slice(1));
    },
};