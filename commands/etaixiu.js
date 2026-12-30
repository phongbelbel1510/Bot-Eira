// commands/etaixiu.js: Tài Xỉu. Gõ `etaixiu <cược> <tai|xiu>` hoặc `etx <cược> <tai|xiu>`.
//   etaixiu 3000 tai | etx 3000 xiu | etx all tai | etx half xiu | etx 5k xiu
//   etaixiu 3000        -> hiện nút chọn Tài / Xỉu, chơi liên tục với cùng số cược
// Luật: 3 xúc xắc, 11-17 là Tài, 4-10 là Xỉu, bộ ba (3 xúc xắc giống nhau) thì nhà cái ăn cả hai. Thắng trả 1:1.
// Kết quả được quyết định và tính tiền ngay lúc lắc (rồi mới chạy hiệu ứng), nên bot có tắt giữa chừng cũng không bị lệch tiền.
// Luật và xác suất nằm ở utils/taixiuLogic.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { getUser, addEira } = require('../utils/db');
const tx = require('../utils/taixiuLogic');   // gọi tx.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;     // không bấm nút trong khoảng này thì gỡ nút
const MAX_ANIM = 10;        // tối đa số hiệu ứng chạy cùng lúc; vượt thì ván mới hiện kết quả luôn (tránh Discord giới hạn tốc độ)

const spinning = new Set(); // người đang có ván đang lắc
let animating = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FACE = [1, 2, 3, 4, 5, 6].map((n) => `${n}\uFE0F\u20E3`);   // 1️⃣ ... 6️⃣
const sideLabel = (s) => `${tx.SIDES[s].emoji} ${tx.SIDES[s].name}`;
const randFace = () => FACE[Math.floor(Math.random() * 6)];   // chỉ để hiệu ứng lắc, không liên quan kết quả

// ---------- hiển thị ----------
function sideRow(bet, bal) {
    const mk = (s, style) => new ButtonBuilder().setCustomId(`tx:${s}`)
        .setLabel(`${tx.SIDES[s].name} (${tx.SIDES[s].range})`).setEmoji(tx.SIDES[s].emoji).setStyle(style).setDisabled(bet > bal);
    return new ActionRowBuilder().addComponents(mk('tai', ButtonStyle.Danger), mk('xiu', ButtonStyle.Primary));
}

function pickView(id, session, note) {
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    lines.push(`Cược **${num(session.bet)}** Eira. Chọn cửa để lắc:`,
        `${sideLabel('tai')} (tổng 11–17) · ${sideLabel('xiu')} (tổng 4–10) · thắng ×2 · bộ ba nhà cái ăn`, '', `<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    const embed = new EmbedBuilder().setColor(0xe67e22).setTitle('🎲 Tài Xỉu').setDescription(lines.join('\n'));
    return { embeds: [embed], components: [sideRow(session.bet, bal)] };
}

const titleOf = (session, r) => `🎲 Tài Xỉu · ${num(session.bet)} Eira vào ${sideLabel(r.side)}`;

// k = 0..3: đang lắc (xúc xắc nhảy loạn), k = 4: mở xúc xắc 1, k = 5: mở xúc xắc 2
function rollView(session, r, k) {
    const dice = k <= 3 ? [randFace(), randFace(), randFace()]
        : k === 4 ? [FACE[r.dice[0] - 1], '❓', '❓'] : [FACE[r.dice[0] - 1], FACE[r.dice[1] - 1], '❓'];
    const head = k <= 3 ? 'Đang lắc xúc xắc...' : 'Đang mở bát...';
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle(titleOf(session, r)).setDescription(`${head}\n\n🎲 ${dice.join(' ')}`);
    return { embeds: [embed], components: [] };
}

function resultView(id, session, r) {
    const bal = getUser(id).eira;
    const faces = r.dice.map((d) => FACE[d - 1]).join(' ');
    let line1, line2, color;
    if (r.result === 'triple') {
        line1 = `🎲 ${faces}  = **${r.sum}** → **BỘ BA ${r.dice[0]}-${r.dice[0]}-${r.dice[0]}**, nhà cái ăn cả hai cửa!`;
        line2 = `💥 Tài và Xỉu đều thua, **−${num(session.bet)}** Eira`;
        color = 0xe74c3c;
    } else if (r.net > 0) {
        line1 = `🎲 ${faces}  = **${r.sum}** → **${sideLabel(r.result)}**`;
        line2 = `🎉 Bạn đặt ${sideLabel(r.side)}, trúng! **+${num(r.net)}** Eira`;
        color = 0x2ecc71;
    } else {
        line1 = `🎲 ${faces}  = **${r.sum}** → **${sideLabel(r.result)}**`;
        line2 = `💔 Bạn đặt ${sideLabel(r.side)}, thua **−${num(-r.net)}** Eira`;
        color = 0xe74c3c;
    }
    const embed = new EmbedBuilder().setColor(color).setTitle(titleOf(session, r)).setDescription(`${line1}\n\n${line2}\n<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    return { embeds: [embed], components: [sideRow(session.bet, bal)] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0xe67e22).setTitle('🎲 Tài Xỉu')
        .setDescription([
            '**Cách chơi:** `etaixiu <cược> <tai|xiu>` hoặc `etx <cược> <tai|xiu>`',
            'VD: `etx 3000 tai`, `etaixiu 5k xiu`, `etx half tai`, `etx all xiu`.',
            'Bỏ trống cửa (`etx 3000`) thì chọn Tài / Xỉu bằng nút, rồi bấm tiếp để chơi liên tục.',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**Luật:** lắc 3 xúc xắc.',
            `• ${sideLabel('tai')}: tổng 11–17 · ${sideLabel('xiu')}: tổng 4–10. Thắng nhận gấp đôi cược.`,
            '• **Bộ ba** (3 xúc xắc giống nhau, VD 2-2-2, 4-4-4, 6-6-6): nhà cái ăn cả Tài và Xỉu.',
            'Mỗi cửa thắng 48,6%, tỉ lệ hoàn vốn 97,2%.',
        ].join('\n'));
}

// ---------- một ván ----------
// Tung xúc xắc và tính tiền ngay (đồng bộ). Trả về { ok, roll } hoặc { ok: false }
function prepare(id, session, side) {
    if (session.bet > getUser(id).eira) return { ok: false };
    const dice = tx.roll();
    const c = tx.classify(dice);
    const net = tx.netOf(session.bet, side, dice);
    addEira(id, net);
    return { ok: true, roll: { side, dice, sum: c.sum, result: c.result, net } };
}

// Chạy hiệu ứng từ khung 1 (khung 0 đã được người gọi hiện), cuối cùng hiện kết quả
async function play(sent, id, session, r) {
    if (animating < MAX_ANIM) {
        animating++;
        try {
            for (let k = 1; k <= 5; k++) {
                await sleep(tx.FRAME_DELAYS[k - 1] ?? 600);
                await Promise.resolve(sent.edit(rollView(session, r, k))).catch(() => {});
            }
            await sleep(tx.FRAME_DELAYS[5] ?? 800);   // lần mở cuối chậm nhất cho hồi hộp
        } finally { animating--; }
    }
    await Promise.resolve(sent.edit(resultView(id, session, r))).catch(() => {});
}

module.exports = {
    name: 'taixiu',
    aliases: ['tx'],
    description: 'Tài Xỉu: lắc 3 xúc xắc, đoán Tài hay Xỉu',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });

        // tách cửa (tai / xiu) và số tiền, theo thứ tự nào cũng được
        let side = null;
        const rest = [];
        for (const a of args.slice(0, 3)) {
            const s = tx.parseSide(a);
            if (s && !side) side = s; else rest.push(a);
        }
        if (!rest.length) return msg.reply('Thiếu số tiền cược. VD: `etx 3000 tai`.');
        if (spinning.has(id)) return msg.reply('Bạn đang có một ván đang lắc, đợi chút nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(rest[0], bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `etx 3000 tai`, `etx 5k xiu`, `etx all tai`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const session = { bet };

        // --- nút chọn cửa: dùng cho cả lần đầu (chưa chọn cửa) và các ván tiếp theo ---
        const attach = (sent) => {
            const col = sent.createMessageComponentCollector({
                idle: IDLE_MS,
                filter: (i) => {
                    if (i.user.id !== id) {
                        i.reply({ content: 'Đây là ván của người khác nhé! Gõ `etx <cược> <tai|xiu>` để tự chơi.', ephemeral: true }).catch(() => {});
                        return false;
                    }
                    return true;
                },
            });
            col.on('collect', async (i) => {
                try {
                    if (spinning.has(id)) { await i.reply({ content: 'Đang lắc, đợi chút nhé!', ephemeral: true }); return; }
                    const s = String(i.customId).replace('tx:', '');
                    if (!tx.SIDES[s]) return;
                    const prep = prepare(id, session, s);
                    if (!prep.ok) { await i.update(pickView(id, session, '⚠️ Không đủ Eira để cược mức này.')); return; }
                    spinning.add(id);
                    try {
                        await i.update(rollView(session, prep.roll, 0));
                        await play(sent, id, session, prep.roll);
                    } finally { spinning.delete(id); }
                } catch (err) {
                    console.error('[taixiu]', err);
                    spinning.delete(id);
                    i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
                }
            });
            col.on('end', () => { Promise.resolve(sent.edit({ components: [] })).catch(() => {}); });
        };

        if (!side) {
            const sent = await msg.reply(pickView(id, session, note));
            attach(sent);
            return;
        }

        // đã chọn cửa: lắc luôn
        const prep = prepare(id, session, side);
        spinning.add(id);
        try {
            const sent = await msg.reply(rollView(session, prep.roll, 0));
            attach(sent);
            await play(sent, id, session, prep.roll);
        } catch (err) {
            console.error('[taixiu]', err);
        } finally { spinning.delete(id); }
    },
};