// commands/eduangua.js: đua ngựa 4 con. Có hai cách chơi:
//   1) BÀN CHUNG (nhiều người): gõ `edua` (hoặc `eduangua`) không kèm gì. Bot mở bàn có 4 nút ngựa trong 30 giây. Ai muốn cược thì
//      bấm nút ngựa rồi nhập số tiền vào ô hiện ra. Trong lúc cược KHÔNG ai biết ai cược con nào. Hết giờ cược thì cả bàn cùng xem đua,
//      xong mới công bố ai thắng, ai thua, được / mất bao nhiêu.
//   2) CHƠI RIÊNG (lệnh nhanh, không ai khác chơi cùng): `edua 5000 2` (cược 5.000 vào ngựa 2), hoặc `edua 5000` rồi chọn ngựa bằng nút.
//      Cũng nhận 5k, 1.5m, half, all, và thứ tự ngược `edua 2 5000`.
//   edua help -> xem luật và bảng tỉ lệ
// 4 con có tỉ lệ thắng gần như bằng nhau (chênh nhẹ) và hệ số trả cũng chênh nhẹ. Đặt đúng con về nhất thì ăn.
// Ván riêng: kết quả và tiền được tính ngay lúc xuất phát (rồi mới chạy hiệu ứng).
// Bàn chung: tiền cược bị trừ ngay khi đặt, kết quả và tiền được chốt ngay khi hết giờ cược (trước khi chạy hiệu ứng). Nếu bot tắt khi bàn
// còn đang mở, lần khởi động sau sẽ hoàn lại tiền cược (bảng horse_pending).
// Ngựa, tỉ lệ, hệ số, đường đua và tốc độ hiệu ứng nằm ở utils/horseLogic.js.
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { raw, getUser, spend, addEira } = require('../utils/db');
const horse = require('../utils/horseLogic');   // gọi horse.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;     // không bấm nút trong khoảng này thì gỡ nút
const MAX_ANIM = 10;        // tối đa số cuộc đua chạy hiệu ứng cùng lúc; vượt thì ván mới hiện kết quả luôn (tránh Discord giới hạn tốc độ)

// Cấu hình bàn chung (đọc lúc chạy để dễ thay khi kiểm thử)
const cfg = {
    BETTING_MS: 30_000,        // thời gian mở cược của một bàn
    EDIT_THROTTLE_MS: 2_000,   // cập nhật số người tham gia trên bảng tối đa mỗi chừng này
    MAX_PLAYERS: 25,           // số người tối đa mỗi bàn (để bảng kết quả không bị quá dài)
};

const racing = new Set();   // người đang có cuộc đua riêng đang chạy
const tables = new Map();   // kênh -> bàn chung đang mở (mỗi kênh một bàn)
let animating = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- bàn chung: tiền cược giữ lại trong lúc mở cược, hoàn lại nếu bot tắt giữa chừng ----------
raw.exec('CREATE TABLE IF NOT EXISTS horse_pending (table_id TEXT NOT NULL, user_id TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (table_id, user_id))');
(function refundUnfinished() {
    const rows = raw.prepare('SELECT user_id, amount FROM horse_pending').all();
    if (!rows.length) return;
    raw.exec('BEGIN');
    try {
        for (const r of rows) addEira(r.user_id, r.amount);
        raw.exec('DELETE FROM horse_pending');
        raw.exec('COMMIT');
        console.log(`[duangua] đã hoàn cược cho ${rows.length} lượt cược ở bàn dang dở khi bot khởi động lại`);
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
})();

// Trừ n Eira làm tiền cược của bàn. false nếu không đủ tiền.
function stakeTable(tableId, userId, n) {
    raw.exec('BEGIN');
    try {
        if (!spend(userId, n)) { raw.exec('ROLLBACK'); return false; }
        raw.prepare('INSERT INTO horse_pending (table_id, user_id, amount) VALUES (?, ?, ?)').run(tableId, userId, n);
        raw.exec('COMMIT');
        return true;
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}
// Chốt cả bàn trong một giao dịch: trả tiền cho người thắng, xóa ghi nhận dang dở. entries: [{ userId, returned }]
function settleTable(tableId, entries) {
    raw.exec('BEGIN');
    try {
        for (const e of entries) if (e.returned > 0) addEira(e.userId, e.returned);
        raw.prepare('DELETE FROM horse_pending WHERE table_id = ?').run(tableId);
        raw.exec('COMMIT');
    } catch (err) { raw.exec('ROLLBACK'); throw err; }
}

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
    lines.push(`Cược **${num(session.bet)}** Eira. Chọn ngựa bạn tin sẽ về nhất:`, lineup(), '', `<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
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
        .setDescription(`${trackText(race.frames[horse.FRAMES], race.pick)}\n\n${ranking}\n\n${text}\n<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    return { embeds: [embed], components: [pickRow(session.bet, bal)] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0x8e5a2b).setTitle('🏇 Đua ngựa')
        .setDescription([
            '**Bàn chung (nhiều người):** gõ `edua` (hoặc `eduangua`). Bot mở bàn 4 nút ngựa. Bấm nút ngựa bạn chọn rồi nhập số tiền cược.',
            `Trong lúc cược không ai biết ai cược con nào. Hết ${Math.round(cfg.BETTING_MS / 1000)} giây là đua, xong mới công bố ai thắng, ai thua, được / mất bao nhiêu.`,
            '',
            '**Chơi riêng (lệnh nhanh, không ai khác chơi cùng):** `edua <cược> <ngựa 1-4>`',
            'VD: `edua 5000 2`, `edua 5k 4`, `edua half 1`, `edua all 3`. Bỏ trống ngựa (`edua 5000`) thì chọn bằng nút.',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**4 con ngựa:**',
            lineup(),
            '',
            'Đặt đúng con về nhất thì nhận tiền cược nhân hệ số, đặt sai thì mất cược. 4 con có sức gần như nhau: con thắng ít hơn một chút thì trả cao hơn một chút.',
            'Tỉ lệ hoàn vốn mỗi con khoảng 93%.',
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

// ---------- bàn chung ----------
const tableTitle = (n) => `🏇 Đua ngựa · bàn chung${n != null ? ` · ${n} người chơi` : ''}`;

function lobbyView(table) {
    const lines = [
        '🏁 **Bàn đua ngựa đang mở!** Bấm nút ngựa bạn tin sẽ về nhất, rồi nhập số tiền cược.',
        '', lineup(), '',
        `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira · mỗi người một cược, không đổi được.`,
        `⏳ Đóng cược <t:${Math.floor(table.endsAt / 1000)}:R>`,
        `👥 **${table.bets.size}** người đã đặt cược. Ai cược con nào được giữ kín đến hết trận.`,
    ];
    const row = new ActionRowBuilder();
    horse.HORSES.forEach((h, i) => row.addComponents(new ButtonBuilder().setCustomId(`hr:${i + 1}`)
        .setLabel(`Ngựa ${h.n} ${multText(i)}`).setEmoji(h.emoji).setStyle([ButtonStyle.Danger, ButtonStyle.Secondary, ButtonStyle.Secondary, ButtonStyle.Primary][i])));
    const embed = new EmbedBuilder().setColor(0x8e5a2b).setTitle('🏇 Đua ngựa · bàn chung').setDescription(lines.join('\n'));
    return { embeds: [embed], components: [row] };
}

function tableRaceView(table, race, k) {
    const head = k === 0 ? '🔒 Đã đóng cược. 🏁 Xuất phát!' : 'Đang đua...';
    const embed = new EmbedBuilder().setColor(0x3498db).setTitle(tableTitle(race.results.length)).setDescription(`${head}\n\n${trackText(race.frames[k], null)}`);
    return { embeds: [embed], components: [] };
}

// Kết quả cả bàn: ai thắng, ai thua, được / mất bao nhiêu (chỉ công bố sau khi hết trận)
function tableResultView(race) {
    const { results } = race;
    const ranking = race.order.map((h, r) => `${MEDALS[r]} ${horse.HORSES[h].name}`).join(' · ');
    const line = (r) => `<@${r.userId}> cược ${num(r.bet)} vào ${label(r.pick)} → ${r.net > 0 ? `**+${num(r.net)}**` : `**−${num(-r.net)}**`}`;
    const cap = (list) => (list.length > 20 ? [...list.slice(0, 20).map(line), `… và ${list.length - 20} người khác`] : list.map(line));
    const winners = results.filter((r) => r.net > 0).sort((a, b) => b.net - a.net);
    const losers = results.filter((r) => r.net <= 0).sort((a, b) => b.bet - a.bet);
    const lines = [trackText(race.frames[horse.FRAMES], null), '', ranking, '', `🏆 ${label(race.winner)} về nhất!`, ''];
    lines.push(winners.length ? `🎉 **Người thắng (${winners.length}):**\n${cap(winners).join('\n')}` : '🎉 Không ai đặt đúng con về nhất.');
    lines.push('', losers.length ? `💔 **Người thua (${losers.length}):**\n${cap(losers).join('\n')}` : '💔 Không ai thua.');
    const embed = new EmbedBuilder().setColor(winners.length ? 0x2ecc71 : 0xe74c3c).setTitle(tableTitle(results.length)).setDescription(lines.join('\n'));
    return { embeds: [embed], components: [] };
}

// Cập nhật số người tham gia trên bảng, gộp lại để không bị Discord giới hạn tốc độ
function markDirty(table) {
    if (table.editTimer || table.closed) return;
    table.editTimer = setTimeout(async () => {
        table.editTimer = null;
        if (!table.closed) await Promise.resolve(table.sent.edit(lobbyView(table))).catch(() => {});
    }, cfg.EDIT_THROTTLE_MS);
}

// Người chơi nhập số tiền trong ô hiện ra sau khi bấm nút ngựa
async function handleBetClick(table, i) {
    const userId = i.user.id;
    const pick = Number(String(i.customId).replace('hr:', '')) - 1;
    if (!(pick >= 0 && pick < horse.HORSES.length)) return;
    const say = (content) => i.reply({ content, ephemeral: true }).catch(() => {});
    if (table.closed) return void (await say('⏰ Bàn này đã đóng cược rồi.'));
    const mine = table.bets.get(userId);
    if (mine) return void (await say(`Bạn đã đặt **${num(mine.bet)}** Eira vào ${label(mine.pick)} rồi, không đổi được. Cược của bạn được giữ kín đến hết trận.`));
    if (table.bets.size >= cfg.MAX_PLAYERS) return void (await say(`Bàn đã đủ ${cfg.MAX_PLAYERS} người.`));

    const modalId = `hrm:${table.id}:${userId}:${pick}`;
    const modal = new ModalBuilder().setCustomId(modalId).setTitle(`Cược ngựa ${horse.HORSES[pick].n} ${horse.HORSES[pick].name} (${multText(pick)})`)
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('amount')
            .setLabel(`Số tiền cược (${num(MIN_BET)} - ${num(MAX_BET)} Eira)`).setStyle(TextInputStyle.Short)
            .setPlaceholder('VD: 5000, 5k, half, all').setRequired(true).setMinLength(1).setMaxLength(12)));
    await i.showModal(modal);
    const sub = await i.awaitModalSubmit({
        time: Math.max(10_000, table.endsAt - Date.now() + 5_000),
        filter: (m) => m.customId === modalId && m.user.id === userId,
    }).catch(() => null);
    if (!sub) return;   // đóng ô nhập hoặc hết giờ nhập

    const reply = (content) => sub.reply({ content, ephemeral: true }).catch(() => {});
    if (table.closed) return void (await reply('⏰ Bàn đã đóng cược trước khi bạn gửi, bạn chưa bị trừ tiền.'));
    if (table.bets.has(userId)) return void (await reply('Bạn đã đặt cược ở bàn này rồi.'));
    if (table.bets.size >= cfg.MAX_PLAYERS) return void (await reply(`Bàn đã đủ ${cfg.MAX_PLAYERS} người.`));

    const bal = getUser(userId).eira;
    let { bet, special } = parseBet(sub.fields.getTextInputValue('amount'), bal);
    if (!Number.isSafeInteger(bet)) return void (await reply('Số tiền không hợp lệ. VD: `5000`, `5k`, `half`, `all`. Bấm lại nút ngựa để nhập lại.'));
    let note = '';
    if (special && bet > MAX_BET) { bet = MAX_BET; note = ` (cược tối đa là ${num(MAX_BET)} Eira)`; }
    if (bet < MIN_BET) return void (await reply(`Cược tối thiểu là ${num(MIN_BET)} Eira. Bấm lại nút ngựa để nhập lại.`));
    if (bet > MAX_BET) return void (await reply(`Cược tối đa là ${num(MAX_BET)} Eira. Bấm lại nút ngựa để nhập lại.`));
    if (bet > bal) return void (await reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`));
    if (!stakeTable(table.id, userId, bet)) return void (await reply('Không đủ Eira để cược.'));

    table.bets.set(userId, { bet, pick });
    await reply(`✅ Đã đặt **${num(bet)}** Eira vào ${label(pick)} (${multText(pick)})${note}. Cược của bạn được giữ kín đến hết trận.`);
    markDirty(table);
}

// Hết giờ cược: chốt thứ hạng và tiền ngay, rồi chạy hiệu ứng và công bố kết quả
async function closeTable(table) {
    if (table.closed) return;
    table.closed = true;
    tables.delete(table.channelId);
    clearTimeout(table.editTimer);
    try {
        if (table.bets.size === 0) {
            const embed = new EmbedBuilder().setColor(0x95a5a6).setTitle('🏇 Đua ngựa · bàn chung').setDescription('⏰ Hết giờ cược, không ai đặt cược nên bàn đã đóng.');
            await Promise.resolve(table.sent.edit({ embeds: [embed], components: [] })).catch(() => {});
            return;
        }
        const order = horse.draw();
        const winner = order[0];
        const results = [...table.bets].map(([userId, b]) => {
            const returned = b.pick === winner ? Math.floor(b.bet * horse.HORSES[b.pick].mult) : 0;
            return { userId, bet: b.bet, pick: b.pick, returned, net: returned - b.bet };
        });
        settleTable(table.id, results);   // chốt tiền ngay (đồng bộ), phần dưới chỉ là hiệu ứng
        const race = { order, winner, results, frames: horse.trajectories(order) };

        await Promise.resolve(table.sent.edit(tableRaceView(table, race, 0))).catch(() => {});
        if (animating < MAX_ANIM) {
            animating++;
            try {
                for (let k = 1; k < horse.FRAMES; k++) {
                    await sleep(horse.FRAME_DELAYS[k - 1] ?? 700);
                    await Promise.resolve(table.sent.edit(tableRaceView(table, race, k))).catch(() => {});
                }
                await sleep(horse.FRAME_DELAYS[horse.FRAMES - 1] ?? 1000);
            } finally { animating--; }
        }
        await Promise.resolve(table.sent.edit(tableResultView(race))).catch(() => {});
    } catch (err) {
        console.error('[duangua]', err);
    }
}

// Mở bàn chung ở kênh hiện tại
async function openTable(msg) {
    const channelId = msg.channel?.id ?? msg.channelId;
    if (tables.has(channelId)) return msg.reply('Đang có một bàn đua ngựa mở ở kênh này rồi, bấm nút trên bảng để vào cược nhé. Muốn chơi riêng một mình thì gõ `edua <cược> <ngựa>`.');
    const table = { id: `${channelId}:${Date.now()}`, channelId, bets: new Map(), closed: false, endsAt: Date.now() + cfg.BETTING_MS, editTimer: null, sent: null };
    tables.set(channelId, table);
    try {
        table.sent = await msg.reply(lobbyView(table));
    } catch (err) {
        tables.delete(channelId);
        throw err;
    }
    const col = table.sent.createMessageComponentCollector({ time: cfg.BETTING_MS });
    col.on('collect', (i) => handleBetClick(table, i).catch((err) => {
        console.error('[duangua]', err);
        i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
    }));
    col.on('end', () => closeTable(table));
}

module.exports = {
    _cfg: cfg,   // chỉ để kiểm thử
    name: 'duangua',
    aliases: ['dua', 'horse'],
    description: 'Đua ngựa 4 con: đặt cược vào con bạn tin sẽ về nhất',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return openTable(msg);                                         // bàn chung
        if (['help', 'luat', 'huongdan'].includes(String(args[0]).toLowerCase())) return msg.reply({ embeds: [helpEmbed()] });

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