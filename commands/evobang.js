// commands/evobang.js: Vỡ băng. Gõ `evobang <cược>` (hoặc `ebang <cược>`).
//   evobang 5000 | evobang 5k | evobang half | evobang all
// 8 ô băng xếp 2 hàng x 4 cột. Chim cánh cụt đi từ trái sang phải; mỗi bước chọn ô băng ở hàng trên hoặc hàng dưới của cột đó,
// trong 2 ô có 1 ô vỡ. Trúng ô vỡ thì ô băng biến mất, chim chìm và thua. Sau mỗi bước có thể dừng lại rút tiền.
// Luật và hệ số nằm ở utils/iceLogic.js (đã kiểm thử), file này lo tiền, nút bấm và hiển thị.
// Tiền cược bị trừ ngay khi vào ván, trả lại (kèm tiền thắng) khi chốt ván. Nếu bot tắt giữa chừng, lần khởi động sau sẽ
// hoàn lại toàn bộ tiền cược của các ván dang dở (bảng ice_pending).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { raw, getUser, spend, addEira } = require('../utils/db');
const ice = require('../utils/iceLogic');   // gọi ice.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;   // quá thời gian này không bấm gì: tự dừng rút tiền (đã đi ≥1 bước) hoặc hoàn cược (chưa đi bước nào)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tiền: trừ cược / trả thưởng, có ghi nhận ván dang dở để hoàn tiền nếu bot tắt ----------
raw.exec('CREATE TABLE IF NOT EXISTS ice_pending (user_id TEXT PRIMARY KEY, amount INTEGER NOT NULL)');
(function refundUnfinished() {
    const rows = raw.prepare('SELECT user_id, amount FROM ice_pending').all();
    if (!rows.length) return;
    raw.exec('BEGIN');
    try {
        for (const r of rows) addEira(r.user_id, r.amount);
        raw.exec('DELETE FROM ice_pending');
        raw.exec('COMMIT');
        console.log(`[vobang] đã hoàn cược cho ${rows.length} ván dang dở khi bot khởi động lại`);
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
})();

// Trừ n Eira làm tiền cược. false nếu không đủ tiền.
function stake(id, n) {
    raw.exec('BEGIN');
    try {
        if (!spend(id, n)) { raw.exec('ROLLBACK'); return false; }
        raw.prepare('INSERT INTO ice_pending (user_id, amount) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET amount = amount + excluded.amount').run(id, n);
        raw.exec('COMMIT');
        return true;
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}
// Chốt ván: trả lại `amount` Eira (đã gồm cược; 0 nếu chim chìm) và xóa ghi nhận dang dở
function payOut(id, amount) {
    raw.exec('BEGIN');
    try {
        if (amount > 0) addEira(id, amount);
        raw.prepare('DELETE FROM ice_pending WHERE user_id = ?').run(id);
        raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}

const active = new Set();   // người đang có ván chưa xong (mỗi người một ván)

// ---------- hiển thị ----------
const x = (m) => `×${m.toFixed(2)}`;
const rowName = (r) => (r === 0 ? 'trên' : 'dưới');

// Nút một ô băng. pendingTile = ô vừa bấm (đang "rắc rắc", khóa toàn bộ bàn).
function tileButton(g, row, col, pendingTile) {
    const b = new ButtonBuilder().setCustomId(`ib:t:${row}:${col}`);
    const stepped = col < g.step && g.path[col] === row;          // chim đã đi qua ô này
    const here = stepped && col === g.step - 1;                    // ô chim đang đứng

    if (g.over) {                                                  // hết ván: lộ hết ô vỡ
        if (g.bad[col] === row) {
            return b.setEmoji('🌊').setStyle(ice.tileIndex(row, col) === g.hit ? ButtonStyle.Danger : ButtonStyle.Secondary).setDisabled(true);
        }
        if (stepped) return b.setEmoji(here && g.result !== 'bust' ? '🐧' : '🐾').setStyle(ButtonStyle.Success).setDisabled(true);
        return b.setEmoji('🧊').setStyle(ButtonStyle.Secondary).setDisabled(true);
    }
    if (pendingTile) {                                             // đang bước lên: khóa hết, chim ở ô vừa bấm
        if (pendingTile.row === row && pendingTile.col === col) return b.setEmoji('🐧').setStyle(ButtonStyle.Primary).setDisabled(true);
        return stepped ? b.setEmoji('🐾').setStyle(ButtonStyle.Success).setDisabled(true) : b.setEmoji('🧊').setStyle(ButtonStyle.Secondary).setDisabled(true);
    }
    if (stepped) return b.setEmoji(here ? '🐧' : '🐾').setStyle(ButtonStyle.Success).setDisabled(true);
    if (col === g.step) return b.setEmoji('🧊').setStyle(ButtonStyle.Primary);   // hai ô của cột hiện tại: bấm được
    return b.setEmoji('🧊').setStyle(ButtonStyle.Secondary).setDisabled(true);
}

function view(id, round, note, pendingTile) {
    const g = round.g;
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    let color = 0x5dade2;

    if (pendingTile) {
        lines.push(`🐧 Chim cánh cụt bước lên ô băng **hàng ${rowName(pendingTile.row)}**, cột ${pendingTile.col + 1}...`, '', '🧊 *rắc... rắc...*');
    } else if (!g.over) {
        if (g.step === 0) lines.push('🐧 Chim cánh cụt đứng ở bờ. Chọn ô băng **hàng trên** hoặc **hàng dưới** của cột 1 (trong 2 ô có 1 ô sẽ vỡ).');
        else lines.push(`🐧 Đã đi **${g.step}/${ice.COLS}** ô băng`, `Hệ số hiện tại **${x(ice.currentMult(g))}** → dừng lại rút được **${num(ice.payoutOf(g))}** Eira (lãi +${num(ice.payoutOf(g) - g.bet)})`);
        lines.push(`Bước tiếp theo: an toàn **50%**, nếu qua hệ số lên **${x(ice.multiplier(g.step + 1))}**`, '', `Chọn ô băng ở cột ${g.step + 1}.`);
    } else {
        if (g.result === 'bust') {
            lines.push(`💥 **Rắc!** Ô băng vỡ và biến mất, chim cánh cụt chìm xuống nước 🌊🐧. Mất **${num(g.bet)}** Eira${g.step ? ` (đã đi ${g.step} ô băng)` : ''}`);
            color = 0xe74c3c;
        } else if (g.result === 'refund') {
            lines.push(`⏰ Hết thời gian khi chim chưa bước lên băng, đã hoàn lại cược **${num(g.bet)}** Eira.`);
            color = 0x95a5a6;
        } else {
            const head = g.result === 'cross' ? `🏆 **Chim cánh cụt qua hết ${ice.COLS} ô băng!**` : '🐧 **Chim cánh cụt dừng lại an toàn trên băng!**';
            lines.push(`${head} ${x(ice.multiplier(g.step))} → nhận **${num(g.payout)}** Eira (lãi **+${num(g.payout - g.bet)}**)`);
            color = g.result === 'cross' ? 0xf1c40f : 0x2ecc71;
        }
        lines.push(`<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    }

    const embed = new EmbedBuilder().setColor(color).setTitle(`🧊 Vỡ băng · cược ${num(g.bet)} Eira`).setDescription(lines.join('\n'));
    const rows = [];
    for (let r = 0; r < ice.ROWS; r++) {
        const row = new ActionRowBuilder();
        for (let c = 0; c < ice.COLS; c++) row.addComponents(tileButton(g, r, c, pendingTile));
        rows.push(row);
    }
    const ctl = new ActionRowBuilder();
    if (g.over) {
        ctl.addComponents(new ButtonBuilder().setCustomId('ib:again').setEmoji('🔁').setStyle(ButtonStyle.Success).setDisabled(g.bet > bal)
            .setLabel(`Chơi lại (cược ${num(g.bet)})`));
    } else {
        ctl.addComponents(new ButtonBuilder().setCustomId('ib:cash').setEmoji('🛑').setStyle(ButtonStyle.Success).setDisabled(g.step < 1 || !!pendingTile)
            .setLabel(g.step < 1 ? 'Dừng lại (bước ít nhất 1 ô)' : `Dừng lại, rút ${num(ice.payoutOf(g))} Eira (${x(ice.currentMult(g))})`));
    }
    rows.push(ctl);
    return { embeds: [embed], components: rows };
}

function helpEmbed() {
    const table = Array.from({ length: ice.COLS }, (_, k) => `Bước ${k + 1}: ${x(ice.multiplier(k + 1))}`).join(' · ');
    return new EmbedBuilder().setColor(0x5dade2).setTitle('🧊 Vỡ băng')
        .setDescription([
            '**Cách chơi:** `evobang <cược>` hoặc `ebang <cược>`',
            `VD: \`evobang 5000\`, \`ebang 5k\`, \`ebang half\`, \`ebang all\`. Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            `**Luật:** ${ice.ROWS * ice.COLS} ô băng, 2 hàng × ${ice.COLS} cột. Chim cánh cụt 🐧 đi từ trái sang phải, mỗi bước chọn ô băng ở **hàng trên** hoặc **hàng dưới**.`,
            'Trong 2 ô của mỗi cột có 1 ô băng **vỡ**. Bước trúng ô vỡ thì ô băng biến mất, chim chìm và bạn thua.',
            'Sau mỗi bước bấm **Dừng lại** để rút tiền, hoặc bước tiếp để tăng hệ số. Qua hết cả 4 cột sẽ tự rút hệ số cao nhất.',
            '',
            `**Hệ số (nhận về trên 1 Eira cược):** ${table}`,
            'Dù dừng ở bước nào, tỉ lệ hoàn vốn cũng là 97%.',
        ].join('\n'));
}

module.exports = {
    name: 'vobang',
    aliases: ['bang'],
    description: 'Vỡ băng: dẫn chim cánh cụt qua 4 cột băng, chọn bước tiếp hay dừng lại',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });
        if (active.has(id)) return msg.reply('Bạn đang có một ván Vỡ băng chưa xong, hãy chơi nốt nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(args[0], bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `evobang 5000`, `ebang 5k`, `ebang all`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const round = { bet, g: null, paid: false, busy: false };

        // Vào ván: trừ cược, tạo bàn băng mới. { ok, msg? }
        const startRound = () => {
            if (active.has(id)) return { ok: false, msg: '⚠️ Bạn đang có ván khác chưa xong.' };
            if (round.bet > getUser(id).eira || !stake(id, round.bet)) return { ok: false, msg: '⚠️ Không đủ Eira để chơi.' };
            active.add(id);
            try { round.g = ice.newGame(round.bet); round.paid = false; } catch (e) { payOut(id, round.bet); active.delete(id); throw e; }
            return { ok: true };
        };
        // Chốt ván một lần duy nhất: trả tiền, mở khóa
        const finish = () => {
            if (round.paid) return;
            round.paid = true;
            payOut(id, round.g.payout);
            active.delete(id);
        };

        let sent;
        try {
            const r = startRound();
            if (!r.ok) return msg.reply(r.msg);
            sent = await msg.reply(view(id, round, note));
        } catch (err) {
            console.error('[vobang]', err);
            if (round.g && !round.paid) { round.g.payout = round.g.bet; finish(); }   // lỗi trước khi hiện ván: hoàn cược
            return msg.reply('Có lỗi khi mở ván, mình đã hoàn lại tiền cược (nếu có). Thử lại nhé.').catch(() => {});
        }

        const col = sent.createMessageComponentCollector({
            idle: IDLE_MS,
            filter: (i) => {
                if (i.user.id !== id) {
                    i.reply({ content: 'Đây là ván của người khác nhé! Gõ `evobang <cược>` để tự chơi.', ephemeral: true }).catch(() => {});
                    return false;
                }
                return true;
            },
        });

        col.on('collect', async (i) => {
            try {
                const cid = String(i.customId);
                const g = round.g;
                if (round.busy) return void (await i.deferUpdate());   // đang "rắc rắc", bỏ qua bấm thêm

                if (cid.startsWith('ib:t:')) {                          // bước lên một ô băng
                    if (!g || g.over) return void (await i.deferUpdate());
                    const [, , r, c] = cid.split(':');
                    const row = Number(r), colN = Number(c);
                    if (colN !== g.step) return void (await i.deferUpdate());   // chỉ bấm được cột hiện tại
                    round.busy = true;
                    try {
                        await i.update(view(id, round, null, { row, col: colN }));   // hồi hộp: bàn khóa, chim đang bước lên
                        await sleep(ice.STEP_DELAY_MS);
                        ice.choose(g, row);
                        if (g.over) finish();
                        await sent.edit(view(id, round));
                    } finally { round.busy = false; }
                    return;
                }
                if (cid === 'ib:cash') {                                // dừng lại rút tiền
                    if (!g || g.over) return void (await i.deferUpdate());
                    let note2 = null;
                    if (!ice.cashOut(g)) note2 = 'Hãy bước lên ít nhất 1 ô băng trước khi dừng lại.'; else finish();
                    await i.update(view(id, round, note2));
                    return;
                }
                if (cid === 'ib:again') {                               // chơi lại cùng cược
                    if (g && !g.over) return void (await i.deferUpdate());
                    const r = startRound();
                    await i.update(r.ok ? view(id, round) : view(id, round, r.msg));
                    return;
                }
                await i.deferUpdate();
            } catch (err) {
                console.error('[vobang]', err);
                round.busy = false;
                i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
            }
        });

        col.on('end', async () => {
            try {
                const g = round.g;
                if (g && !g.over) {
                    // hết giờ: đã đi ≥1 bước thì tự dừng rút tiền, chưa đi bước nào thì hoàn cược
                    if (!ice.cashOut(g)) { g.over = true; g.result = 'refund'; g.payout = g.bet; }
                    finish();
                    await sent.edit({ ...view(id, round, '⏰ Hết thời gian, tự động chốt ván.'), components: [] });
                } else {
                    await sent.edit({ components: [] });
                }
            } catch (err) {
                console.error('[vobang]', err);
                active.delete(id);
            }
        });
    },
};