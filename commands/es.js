// commands/es.js: máy quay hình 3 cuộn. Gõ `es <cược>` (hoặc `eslot <cược>`).
//   es 5000 | es 5k | es 1.5m | es half | es all
// Ba hình giống nhau là ăn: hình thường x2, hình đặc biệt (7️⃣ 💎) x3. Quay dọc, chỉ hiện ô trong ngoặc vuông của từng cuộn,
// các cuộn dừng lần lượt từ trái sang phải. Sau mỗi ván có nút quay tiếp với cùng số cược.
// Kết quả được quyết định và tính tiền ngay lúc quay (rồi mới chạy hiệu ứng), nên bot có tắt giữa chừng cũng không bị lệch tiền.
// Hình, hệ số, tỉ lệ ra và tốc độ hiệu ứng nằm ở utils/slotLogic.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { getUser, addEira } = require('../utils/db');
const slot = require('../utils/slotLogic');   // gọi slot.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;     // không bấm nút trong khoảng này thì gỡ nút
const MAX_ANIM = 10;        // tối đa số hiệu ứng chạy cùng lúc; vượt thì ván mới hiện kết quả luôn (tránh Discord giới hạn tốc độ)

const spinning = new Set(); // người đang có ván đang quay
let animating = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- hiển thị ----------
const titleOf = (bet) => `🎰 Quay hình · cược ${num(bet)} Eira`;

function againRow(bet, bal) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('sl:again').setLabel(`Quay tiếp (cược ${num(bet)})`).setEmoji('🎰')
            .setStyle(ButtonStyle.Success).setDisabled(bet > bal));
}

// k = 0..7: số cuộn đã dừng theo slot.STOPPED[k]; cuộn chưa dừng hiện hình nhảy loạn (chỉ để hiệu ứng, không liên quan kết quả)
function spinView(session, spin, k) {
    const stopped = slot.STOPPED[k] ?? 0;
    const shown = slot.spinFrame(spin.symbols, stopped);
    const head = stopped === 0 ? 'Đang quay...' : stopped === 1 ? 'Cuộn 1 đã dừng...' : 'Cuộn 2 đã dừng...';
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle(titleOf(session.bet)).setDescription(`${head}\n\n${slot.line(shown)}`);
    return { embeds: [embed], components: [] };
}

function resultView(id, session, spin) {
    const bal = getUser(id).eira;
    let text, color;
    if (spin.kind === 'lose') {
        text = `💔 Không trúng, **−${num(session.bet)}** Eira`;
        color = 0xe74c3c;
    } else if (spin.kind === 'special') {
        text = `🌟 **HÌNH ĐẶC BIỆT ${spin.symbols[0]}!** ×${spin.mult} → **+${num(spin.net)}** Eira`;
        color = 0xf1c40f;
    } else {
        text = `🎉 Ba hình giống nhau ${spin.symbols[0]}! ×${spin.mult} → **+${num(spin.net)}** Eira`;
        color = 0x2ecc71;
    }
    const embed = new EmbedBuilder().setColor(color).setTitle(titleOf(session.bet))
        .setDescription(`${slot.line(spin.symbols)}\n\n${text}\n<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    return { embeds: [embed], components: [againRow(session.bet, bal)] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0xe91e63).setTitle('🎰 Quay hình')
        .setDescription([
            '**Cách chơi:** `es <cược>`',
            'VD: `es 5000`, `es 5k`, `es 1.5m`, `es half`, `es all`.',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**Luật:** quay 3 cuộn, **ba hình giống nhau là ăn**.',
            `• Hình thường ${slot.NORMAL.join(' ')}: nhận **×${slot.PAYOUT.normal}** tiền cược.`,
            `• Hình đặc biệt ${slot.SPECIAL.join(' ')}: nhận **×${slot.PAYOUT.special}** tiền cược.`,
            'Không ra ba hình giống nhau là thua.',
            'Khoảng 43% ván trúng. Tỉ lệ hoàn vốn 93%.',
        ].join('\n'));
}

// ---------- một ván ----------
// Quay và tính tiền ngay (đồng bộ). Trả về { ok, spin } hoặc { ok: false }
function prepare(id, session) {
    if (session.bet > getUser(id).eira) return { ok: false };
    const outcome = slot.draw();
    const net = slot.netOf(session.bet, outcome);
    addEira(id, net);
    return { ok: true, spin: { ...outcome, net } };
}

// Chạy hiệu ứng từ khung 1 (khung 0 đã được người gọi hiện), cuối cùng hiện kết quả
async function play(sent, id, session, spin) {
    const last = slot.STOPPED.length;   // khung kết quả
    if (animating < MAX_ANIM) {
        animating++;
        try {
            for (let k = 1; k < last; k++) {
                await sleep(slot.FRAME_DELAYS[k - 1] ?? 600);
                await Promise.resolve(sent.edit(spinView(session, spin, k))).catch(() => {});
            }
            await sleep(slot.FRAME_DELAYS[last - 1] ?? 1000);   // lần dừng cuối chậm nhất cho hồi hộp
        } finally { animating--; }
    }
    await Promise.resolve(sent.edit(resultView(id, session, spin))).catch(() => {});
}

module.exports = {
    name: 's',
    aliases: ['slot', 'slots'],
    description: 'Quay hình 3 cuộn: ba hình giống nhau là ăn x2, hình đặc biệt x3',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });
        if (spinning.has(id)) return msg.reply('Bạn đang có một ván đang quay, đợi chút nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(args[0], bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `es 5000`, `es 5k`, `es half`, `es all`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const session = { bet };

        // nút "Quay tiếp": cùng số cược
        const attach = (sent) => {
            const col = sent.createMessageComponentCollector({
                idle: IDLE_MS,
                filter: (i) => {
                    if (i.user.id !== id) {
                        i.reply({ content: 'Đây là ván của người khác nhé! Gõ `es <cược>` để tự chơi.', ephemeral: true }).catch(() => {});
                        return false;
                    }
                    return true;
                },
            });
            col.on('collect', async (i) => {
                try {
                    if (spinning.has(id)) { await i.reply({ content: 'Đang quay, đợi chút nhé!', ephemeral: true }); return; }
                    const prep = prepare(id, session);
                    if (!prep.ok) { await i.reply({ content: '⚠️ Không đủ Eira để quay tiếp.', ephemeral: true }); return; }
                    spinning.add(id);
                    try {
                        await i.update(spinView(session, prep.spin, 0));
                        await play(sent, id, session, prep.spin);
                    } finally { spinning.delete(id); }
                } catch (err) {
                    console.error('[slot]', err);
                    spinning.delete(id);
                    i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
                }
            });
            col.on('end', () => { Promise.resolve(sent.edit({ components: [] })).catch(() => {}); });
        };

        const prep = prepare(id, session);
        spinning.add(id);
        try {
            const first = spinView(session, prep.spin, 0);
            if (note) first.embeds[0].setDescription(`${note}\n\n${first.embeds[0].data.description}`);
            const sent = await msg.reply(first);
            attach(sent);
            await play(sent, id, session, prep.spin);
        } catch (err) {
            console.error('[slot]', err);
        } finally { spinning.delete(id); }
    },
};