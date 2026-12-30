// commands/eroulette.js: đen đỏ xanh lá. Gõ `eroulette <cược> [màu]` (hoặc `edendo`).
//   eroulette 5000 do | eroulette 5k den | eroulette 1.5m xanh | eroulette all do | eroulette half den
//   eroulette 5000      -> hiện nút chọn màu (Đỏ / Đen / Xanh lá), chơi liên tục với cùng số cược
// Dải màu chạy từng ô rồi dừng dần, ô nằm trong ngoặc vuông ở giữa là ô trúng.
// Kết quả được quyết định và tính tiền ngay lúc quay (rồi mới chạy hiệu ứng), nên bot có tắt giữa chừng cũng không bị lệch tiền.
// Bánh xe, tỉ lệ trả và tốc độ hiệu ứng nằm ở utils/rouletteLogic.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { getUser, addEira } = require('../utils/db');
const roulette = require('../utils/rouletteLogic');   // gọi roulette.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;     // không bấm nút trong khoảng này thì gỡ nút
const MAX_ANIM = 10;        // tối đa số hiệu ứng chạy cùng lúc; vượt thì ván mới hiện kết quả luôn (tránh Discord giới hạn tốc độ)

const spinning = new Set(); // người đang có ván đang quay
let animating = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const label = (c) => `${roulette.COLORS[c].emoji} ${roulette.COLORS[c].name}`;
const oddsText = () => ['red', 'black', 'green'].map((c) => {
    const n = roulette.WHEEL.filter((x) => x === c).length;
    return `${label(c)} ×${roulette.PAYOUT[c]} (${n}/${roulette.WHEEL.length})`;
}).join(' · ');

// ---------- hiển thị ----------
function colorRow(bet, bal) {
    const mk = (c, style) => new ButtonBuilder().setCustomId(`rl:${c}`)
        .setLabel(`${roulette.COLORS[c].name} ×${roulette.PAYOUT[c]}`).setEmoji(roulette.COLORS[c].emoji)
        .setStyle(style).setDisabled(bet > bal);
    return new ActionRowBuilder().addComponents(mk('red', ButtonStyle.Danger), mk('black', ButtonStyle.Secondary), mk('green', ButtonStyle.Success));
}

function pickView(id, session, note) {
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    lines.push(`Cược **${num(session.bet)}** Eira. Chọn màu để quay:`, oddsText(), '', `<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    const embed = new EmbedBuilder().setColor(0x9b59b6).setTitle('🎡 Đen đỏ xanh lá').setDescription(lines.join('\n'));
    return { embeds: [embed], components: [colorRow(session.bet, bal)] };
}

const titleOf = (session, spin) => `🎡 Đen đỏ xanh lá · ${num(session.bet)} Eira vào ${label(spin.color)}`;

function spinView(session, spin, k) {
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle(titleOf(session, spin))
        .setDescription(`Đang quay...\n\n${roulette.strip(spin.centers[k])}`);
    return { embeds: [embed], components: [] };
}

function resultView(id, session, spin) {
    const bal = getUser(id).eira;
    const win = spin.net > 0;
    const text = win
        ? `🎉 Ra **${label(spin.slotColor)}**, bạn trúng! ×${roulette.PAYOUT[spin.color]} → **+${num(spin.net)}** Eira`
        : `💔 Ra **${label(spin.slotColor)}**, bạn đặt ${label(spin.color)} → **−${num(-spin.net)}** Eira`;
    const embed = new EmbedBuilder().setColor(win ? (spin.color === 'green' ? 0xf1c40f : 0x2ecc71) : 0xe74c3c).setTitle(titleOf(session, spin))
        .setDescription(`${roulette.strip(spin.centers[spin.centers.length - 1])}\n\n${text}\n<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    return { embeds: [embed], components: [colorRow(session.bet, bal)] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0x9b59b6).setTitle('🎡 Đen đỏ xanh lá')
        .setDescription([
            '**Cách chơi:** `eroulette <cược> [màu]`',
            'VD: `eroulette 5000 do`, `eroulette 5k den`, `eroulette 1.5m xanh`, `eroulette half do`, `eroulette all den`.',
            'Bỏ trống màu (`eroulette 5000`) thì chọn màu bằng nút, rồi bấm tiếp để chơi liên tục.',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            `**Bánh xe ${roulette.WHEEL.length} ô:** ${oddsText()}`,
            'Dải màu chạy rồi dừng lại, ô trong ngoặc vuông ở giữa là ô trúng.',
            'Trúng đỏ hoặc đen: nhận gấp đôi cược. Trúng xanh lá: nhận gấp 14 lần cược.',
            'Tỉ lệ hoàn vốn mỗi màu là 93,3%.',
        ].join('\n'));
}

// ---------- một ván ----------
// Tính kết quả và tiền ngay (đồng bộ). Trả về { ok, spin } hoặc { ok: false }
function prepare(id, session, color) {
    if (session.bet > getUser(id).eira) return { ok: false };
    const w = roulette.spinSlot();
    const slotColor = roulette.WHEEL[w];
    const net = roulette.netOf(session.bet, color, slotColor);
    addEira(id, net);
    return { ok: true, spin: { color, w, slotColor, net, centers: roulette.centers(w) } };
}

// Chạy hiệu ứng từ khung 1 (khung 0 đã được người gọi hiện). Khung cuối dừng đúng ô trúng và hiện kết quả luôn.
async function play(sent, id, session, spin) {
    const last = spin.centers.length - 1;
    if (animating < MAX_ANIM) {
        animating++;
        try {
            for (let k = 1; k < last; k++) {
                await sleep(roulette.FRAME_DELAYS[k - 1] ?? 800);
                await Promise.resolve(sent.edit(spinView(session, spin, k))).catch(() => {});
            }
            await sleep(roulette.FRAME_DELAYS[last - 1] ?? 800);   // lần dừng cuối chậm nhất cho hồi hộp
        } finally { animating--; }
    }
    await Promise.resolve(sent.edit(resultView(id, session, spin))).catch(() => {});
}

module.exports = {
    name: 'roulette',
    aliases: ['dendo', 'quay', 'spin'],
    description: 'Đen đỏ xanh lá: dải màu quay rồi dừng ở một ô',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });

        // tách màu và số tiền, theo thứ tự nào cũng được ("xanh lá" gồm hai chữ)
        let color = null;
        const rest = [];
        for (let i = 0; i < Math.min(args.length, 4); i++) {
            const a = args[i];
            const two = roulette.parseColor(`${a}${args[i + 1] ?? ''}`);
            if (two === 'green' && !color) { color = 'green'; i++; continue; }
            const c = roulette.parseColor(a);
            if (c && !color) color = c; else rest.push(a);
        }
        if (!rest.length) return msg.reply('Thiếu số tiền cược. VD: `eroulette 5000 do`.');
        if (spinning.has(id)) return msg.reply('Bạn đang có một ván đang quay, đợi chút nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(rest[0], bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `eroulette 5000 do`, `eroulette 5k den`, `eroulette all xanh`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const session = { bet };
        const username = msg.author.username;

        // --- nút chọn màu: dùng cho cả lần đầu (chưa chọn màu) và các ván tiếp theo ---
        const attach = (sent) => {
            const col = sent.createMessageComponentCollector({
                idle: IDLE_MS,
                filter: (i) => {
                    if (i.user.id !== id) {
                        i.reply({ content: 'Đây là ván của người khác nhé! Gõ `eroulette <cược>` để tự chơi.', ephemeral: true }).catch(() => {});
                        return false;
                    }
                    return true;
                },
            });
            col.on('collect', async (i) => {
                try {
                    if (spinning.has(id)) { await i.reply({ content: 'Đang quay, đợi chút nhé!', ephemeral: true }); return; }
                    const c = String(i.customId).replace('rl:', '');
                    if (!roulette.PAYOUT[c]) return;
                    const prep = prepare(id, session, c);
                    if (!prep.ok) { await i.update(pickView(id, session, '⚠️ Không đủ Eira để cược mức này.')); return; }
                    spinning.add(id);
                    try {
                        await i.update(spinView(session, prep.spin, 0));
                        await play(sent, id, session, prep.spin);
                    } finally { spinning.delete(id); }
                } catch (err) {
                    console.error('[roulette]', err);
                    spinning.delete(id);
                    i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
                }
            });
            col.on('end', () => { Promise.resolve(sent.edit({ components: [] })).catch(() => {}); });
        };

        if (!color) {
            const sent = await msg.reply(pickView(id, session, note));
            attach(sent);
            return;
        }

        // đã chọn màu: quay luôn
        const prep = prepare(id, session, color);
        spinning.add(id);
        try {
            const sent = await msg.reply(spinView(session, prep.spin, 0));
            attach(sent);
            await play(sent, id, session, prep.spin);
        } catch (err) {
            console.error('[roulette]', err);
        } finally { spinning.delete(id); }
    },
};