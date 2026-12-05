// commands/eduangua.js: đua ngựa 4 con. Gõ `eduangua <cược> [ngựa 1-4]` (hoặc `edua`).
//   eduangua 5000 2 | edua 5k 4 | edua half 1 | edua all 3
//   eduangua 5000     -> hiện nút chọn ngựa, chơi liên tục với cùng số cược
// Mỗi con có tỉ lệ thắng và hệ số trả riêng (con thắng nhiều trả ít, con thắng ít trả nhiều). Đặt đúng con về nhất thì ăn.
// Kết quả được quyết định và tính tiền ngay lúc xuất phát (rồi mới chạy hiệu ứng), nên bot có tắt giữa chừng cũng không bị lệch tiền.
// Ngựa, tỉ lệ, hệ số, đường đua và tốc độ hiệu ứng nằm ở utils/horseLogic.js.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { getUser, addEira } = require('../utils/db');
const horse = require('../utils/horseLogic');   // gọi horse.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;     // không bấm nút trong khoảng này thì gỡ nút
const MAX_ANIM = 10;        // tối đa số cuộc đua chạy hiệu ứng cùng lúc; vượt thì ván mới hiện kết quả luôn (tránh Discord giới hạn tốc độ)

const racing = new Set();   // người đang có cuộc đua đang chạy
let animating = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣'];
const label = (i) => `${NUM[i]}${horse.HORSES[i].emoji} ${horse.HORSES[i].name}`;
const pct = (i) => `${horse.HORSES[i].weight}%`;
const multText = (i) => `×${horse.HORSES[i].mult}`;
const MEDALS = ['🥇', '🥈', '🥉', '4️⃣'];

// ---------- hiển thị ----------
function lineup() {
    return horse.HORSES.map((_, i) => `${label(i)} · thắng ${pct(i)} · trả ${multText(i)}`).join('\n');
}

// Một làn đua: vị trí pos (0..TRACK), vạch đích 🏁 ở cuối. Con bạn đặt đánh dấu ⭐.
function laneLine(i, pos, pick) {
    const cells = Array.from({ length: horse.TRACK + 1 }, (_, c) => (c === pos ? '🐎' : c === horse.TRACK ? '🏁' : '⬜')).join('');
    return `${NUM[i]}${horse.HORSES[i].emoji} ${cells}${i === pick ? ' ⭐' : ''}`;
}
const trackText = (positions, pick) => positions.map((p, i) => laneLine(i, p, pick)).join('\n');

function pickRow(bet, bal) {
    const styles = [ButtonStyle.Danger, ButtonStyle.Secondary, ButtonStyle.Secondary, ButtonStyle.Primary];
    const row = new ActionRowBuilder();
    horse.HORSES.forEach((h, i) => row.addComponents(new ButtonBuilder().setCustomId(`hr:${i + 1}`)
        .setLabel(`Ngựa ${h.n} ${multText(i)}`).setEmoji(h.emoji).setStyle(styles[i]).setDisabled(bet > bal)));
    return row;
}

function pickView(id, session, note) {
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    lines.push(`Cược **${num(session.bet)}** Eira. Chọn ngựa bạn tin sẽ về nhất:`, lineup(), '', `💰 Số dư: ${eira(bal)}`);
    const embed = new EmbedBuilder().setColor(0x8e5a2b).setTitle('🏇 Đua ngựa').setDescription(lines.join('\n'));
    return { embeds: [embed], components: [pickRow(session.bet, bal)] };
}

const titleOf = (session, race) => `🏇 Đua ngựa · ${num(session.bet)} Eira vào ${label(race.pick)}`;

function raceView(session, race, k) {
    const head = k === 0 ? '🏁 Xuất phát!' : 'Đang đua...';
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle(titleOf(session, race))
        .setDescription(`${head}\n\n${trackText(race.frames[k], race.pick)}`);
    return { embeds: [embed], components: [] };
}

function resultView(id, session, race) {
    const bal = getUser(id).eira;
    const win = race.net > 0;
    const ranking = race.order.map((h, r) => `${MEDALS[r]} ${horse.HORSES[h].name}`).join(' · ');
    const text = win
        ? `🎉 ${label(race.winner)} về nhất! ${multText(race.pick)} → **+${num(race.net)}** Eira`
        : `💔 ${label(race.winner)} về nhất, bạn đặt ${label(race.pick)} → **−${num(-race.net)}** Eira`;
    const embed = new EmbedBuilder().setColor(win ? (race.pick === 3 ? 0xf1c40f : 0x2ecc71) : 0xe74c3c).setTitle(titleOf(session, race))
        .setDescription(`${trackText(race.frames[horse.FRAMES], race.pick)}\n\n${ranking}\n\n${text}\n💰 Số dư: ${eira(bal)}`);
    return { embeds: [embed], components: [pickRow(session.bet, bal)] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0x8e5a2b).setTitle('🏇 Đua ngựa')
        .setDescription([
            '**Cách chơi:** `eduangua <cược> [ngựa 1-4]` hoặc `edua <cược> [ngựa 1-4]`',
            'VD: `edua 5000 2`, `edua 5k 4`, `edua half 1`, `edua all 3`.',
            'Bỏ trống ngựa (`edua 5000`) thì chọn bằng nút, rồi bấm tiếp để chạy liên tục.',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**4 con ngựa:**',
            lineup(),
            '',
            'Đặt đúng con về nhất thì nhận tiền cược nhân hệ số, đặt sai thì mất cược. Con khỏe thì dễ thắng nhưng trả ít, con yếu khó thắng nhưng trả cao.',
            'Tỉ lệ hoàn vốn mỗi con khoảng 92–93%.',
        ].join('\n'));
}

// ---------- một cuộc đua ----------
// Quyết định thứ hạng và tính tiền ngay (đồng bộ). Trả về { ok, race } hoặc { ok: false }
function prepare(id, session, pick) {
    if (session.bet > getUser(id).eira) return { ok: false };
    const order = horse.draw();
    const winner = order[0];
    const net = horse.netOf(session.bet, pick, winner);
    addEira(id, net);
    return { ok: true, race: { pick, order, winner, net, frames: horse.trajectories(order) } };
}

// Chạy hiệu ứng từ khung 1 (khung 0 đã được người gọi hiện), khung cuối dừng đúng thứ hạng và hiện kết quả
async function play(sent, id, session, race) {
    if (animating < MAX_ANIM) {
        animating++;
        try {
            for (let k = 1; k < horse.FRAMES; k++) {
                await sleep(horse.FRAME_DELAYS[k - 1] ?? 700);
                await Promise.resolve(sent.edit(raceView(session, race, k))).catch(() => {});
            }
            await sleep(horse.FRAME_DELAYS[horse.FRAMES - 1] ?? 1000);   // đoạn nước rút cuối chậm nhất cho hồi hộp
        } finally { animating--; }
    }
    await Promise.resolve(sent.edit(resultView(id, session, race))).catch(() => {});
}

module.exports = {
    name: 'duangua',
    aliases: ['dua', 'horse'],
    description: 'Đua ngựa 4 con: đặt cược vào con bạn tin sẽ về nhất',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });

        // tách cược và số ngựa (1-4), theo thứ tự nào cũng được
        let betTok = args[0], pickTok = args[1];
        if (pickTok !== undefined && /^[1-4]$/.test(betTok) && !/^[1-4]$/.test(pickTok)) [betTok, pickTok] = [pickTok, betTok];   // "edua 2 5000"
        let pick = null;
        if (pickTok !== undefined) {
            if (!/^[1-4]$/.test(pickTok)) return msg.reply('Chỉ có 4 con ngựa, số ngựa từ 1 đến 4. VD: `edua 5000 2`.');
            pick = Number(pickTok) - 1;
        }
        if (racing.has(id)) return msg.reply('Bạn đang có một cuộc đua đang chạy, đợi chút nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(betTok, bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `edua 5000 2`, `edua 5k 4`, `edua all 1`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const session = { bet };

        // --- nút chọn ngựa: dùng cho cả lần đầu (chưa chọn ngựa) và các cuộc sau ---
        const attach = (sent) => {
            const col = sent.createMessageComponentCollector({
                idle: IDLE_MS,
                filter: (i) => {
                    if (i.user.id !== id) {
                        i.reply({ content: 'Đây là cuộc đua của người khác nhé! Gõ `edua <cược> [ngựa]` để tự chơi.', ephemeral: true }).catch(() => {});
                        return false;
                    }
                    return true;
                },
            });
            col.on('collect', async (i) => {
                try {
                    if (racing.has(id)) { await i.reply({ content: 'Đang đua, đợi chút nhé!', ephemeral: true }); return; }
                    const p = Number(String(i.customId).replace('hr:', '')) - 1;
                    if (!(p >= 0 && p < horse.HORSES.length)) return;
                    const prep = prepare(id, session, p);
                    if (!prep.ok) { await i.update(pickView(id, session, '⚠️ Không đủ Eira để cược mức này.')); return; }
                    racing.add(id);
                    try {
                        await i.update(raceView(session, prep.race, 0));
                        await play(sent, id, session, prep.race);
                    } finally { racing.delete(id); }
                } catch (err) {
                    console.error('[duangua]', err);
                    racing.delete(id);
                    i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
                }
            });
            col.on('end', () => { Promise.resolve(sent.edit({ components: [] })).catch(() => {}); });
        };

        if (pick === null) {
            const sent = await msg.reply(pickView(id, session, note));
            attach(sent);
            return;
        }

        // đã chọn ngựa: xuất phát luôn
        const prep = prepare(id, session, pick);
        racing.add(id);
        try {
            const first = raceView(session, prep.race, 0);
            if (note) first.embeds[0].setDescription(`${note}\n\n${first.embeds[0].data.description}`);
            const sent = await msg.reply(first);
            attach(sent);
            await play(sent, id, session, prep.race);
        } catch (err) {
            console.error('[duangua]', err);
        } finally { racing.delete(id); }
    },
};