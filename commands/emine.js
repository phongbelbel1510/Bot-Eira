// commands/emine.js: Mines trên lưới 9 ô (3x3). Gõ `emine <cược> [số bom]`.
//   emine 5000 3 | emine 5k 5 | emine half 2 | emine all 1
//   emine 5000     -> hiện nút chọn số bom (1-8), bom càng nhiều hệ số thưởng càng cao
// Mở ô an toàn (💎) để tăng hệ số, rút tiền lúc nào cũng được (sau khi mở ít nhất 1 ô). Trúng bom (💣) thì mất cược.
// Luật và hệ số nằm ở utils/minesLogic.js (đã kiểm thử), file này lo tiền, nút bấm và hiển thị.
// Tiền cược bị trừ ngay khi vào ván, trả lại (kèm tiền thắng) khi chốt ván. Nếu bot tắt giữa chừng, lần khởi động sau sẽ
// hoàn lại toàn bộ tiền cược của các ván dang dở (bảng mine_pending).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { raw, getUser, spend, addEira } = require('../utils/db');
const mn = require('../utils/minesLogic');   // gọi mn.xxx lúc chạy để dễ thay khi kiểm thử
const { parseBet } = require('../utils/bet');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 150_000;
const IDLE_MS = 90_000;   // quá thời gian này không bấm gì: tự rút tiền (đã mở ≥1 ô) hoặc hoàn cược (chưa mở ô nào)

// ---------- tiền: trừ cược / trả thưởng, có ghi nhận ván dang dở để hoàn tiền nếu bot tắt ----------
raw.exec('CREATE TABLE IF NOT EXISTS mine_pending (user_id TEXT PRIMARY KEY, amount INTEGER NOT NULL)');
(function refundUnfinished() {
    const rows = raw.prepare('SELECT user_id, amount FROM mine_pending').all();
    if (!rows.length) return;
    raw.exec('BEGIN');
    try {
        for (const r of rows) addEira(r.user_id, r.amount);
        raw.exec('DELETE FROM mine_pending');
        raw.exec('COMMIT');
        console.log(`[mine] đã hoàn cược cho ${rows.length} ván dang dở khi bot khởi động lại`);
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
})();

// Trừ n Eira làm tiền cược. false nếu không đủ tiền.
function stake(id, n) {
    raw.exec('BEGIN');
    try {
        if (!spend(id, n)) { raw.exec('ROLLBACK'); return false; }
        raw.prepare('INSERT INTO mine_pending (user_id, amount) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET amount = amount + excluded.amount').run(id, n);
        raw.exec('COMMIT');
        return true;
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}
// Chốt ván: trả lại `amount` Eira (đã gồm cược; 0 nếu trúng bom) và xóa ghi nhận dang dở
function payOut(id, amount) {
    raw.exec('BEGIN');
    try {
        if (amount > 0) addEira(id, amount);
        raw.prepare('DELETE FROM mine_pending WHERE user_id = ?').run(id);
        raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}

const active = new Set();   // người đang có ván chưa xong (mỗi người một ván)

// ---------- hiển thị ----------
const x = (m) => `×${m.toFixed(2)}`;
const multTable = () => {
    const lines = [];
    for (let m = mn.MIN_MINES; m <= mn.MAX_MINES; m++) lines.push(`💣 ${m} bom: ô đầu ${x(mn.multiplier(m, 1))} · mở hết ${x(mn.multiplier(m, mn.TILES - m))}`);
    return lines.join('\n');
};

function pickView(id, round, note) {
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    lines.push(`Cược **${num(round.bet)}** Eira. Chọn số bom (bom càng nhiều thưởng càng lớn):`, multTable(), '', `<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    const embed = new EmbedBuilder().setColor(0x9b59b6).setTitle('💣 Mine').setDescription(lines.join('\n'));
    const rows = [];
    for (let r = 0; r < 2; r++) {
        const row = new ActionRowBuilder();
        for (let n = r * 4 + 1; n <= r * 4 + 4; n++) {
            row.addComponents(new ButtonBuilder().setCustomId(`mn:b:${n}`).setLabel(`${n} bom`).setEmoji('💣')
                .setStyle(ButtonStyle.Secondary).setDisabled(round.bet > bal));
        }
        rows.push(row);
    }
    return { embeds: [embed], components: rows };
}

function tileButton(g, i) {
    const b = new ButtonBuilder().setCustomId(`mn:t:${i}`);
    if (!g.over) {
        return g.revealed.has(i) ? b.setEmoji('💎').setStyle(ButtonStyle.Success).setDisabled(true) : b.setEmoji('❓').setStyle(ButtonStyle.Secondary);
    }
    // hết ván: lộ hết bom, ô đã mở sáng xanh, ô an toàn chưa mở để xám
    if (g.bombs.has(i)) return b.setEmoji(i === g.hit ? '💥' : '💣').setStyle(ButtonStyle.Danger).setDisabled(true);
    return b.setEmoji('💎').setStyle(g.revealed.has(i) ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(true);
}

function view(id, round, note) {
    const g = round.g;
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');
    const k = g.revealed.size, total = mn.safeTotal(g);
    let color = 0x3498db;

    if (!g.over) {
        lines.push(`Đã mở **${k}/${total}** ô an toàn`);
        if (k > 0) lines.push(`Hệ số hiện tại **${x(mn.currentMult(g))}** → rút được **${num(mn.payoutOf(g))}** Eira (lãi +${num(mn.payoutOf(g) - g.bet)})`);
        lines.push(`Ô tiếp theo: an toàn **${(mn.nextSafeChance(g) * 100).toFixed(1)}%**, nếu an toàn hệ số lên **${x(mn.multiplier(g.mines, k + 1))}**`, '', 'Chọn một ô ❓ để mở.');
    } else {
        if (g.result === 'bust') {
            lines.push(`💥 **Trúng bom!** Mất **${num(g.bet)}** Eira${k ? ` (đã mở ${k} ô an toàn)` : ''}`);
            color = 0xe74c3c;
        } else if (g.result === 'refund') {
            lines.push(`⏰ Hết thời gian khi chưa mở ô nào, đã hoàn lại cược **${num(g.bet)}** Eira.`);
            color = 0x95a5a6;
        } else {
            const head = g.result === 'clear' ? '🏆 **Mở hết ô an toàn!**' : '<a:eira_coin:1574962469946925106> **Rút tiền!**';
            lines.push(`${head} ${x(mn.multiplier(g.mines, k))} → nhận **${num(g.payout)}** Eira (lãi **+${num(g.payout - g.bet)}**)`);
            color = g.result === 'clear' ? 0xf1c40f : 0x2ecc71;
        }
        lines.push(`<a:eira_coin:1574962469946925106> Số dư: ${eira(bal)}`);
    }

    const embed = new EmbedBuilder().setColor(color).setTitle(`💣 Mine · ${g.mines} bom · cược ${num(g.bet)} Eira`).setDescription(lines.join('\n'));
    const rows = [];
    for (let r = 0; r < 3; r++) {
        const row = new ActionRowBuilder();
        for (let c = 0; c < 3; c++) row.addComponents(tileButton(g, r * 3 + c));
        rows.push(row);
    }
    const ctl = new ActionRowBuilder();
    if (!g.over) {
        ctl.addComponents(new ButtonBuilder().setCustomId('mn:cash').setEmoji('<a:eira_coin:1574962469946925106>').setStyle(ButtonStyle.Success).setDisabled(k < 1)
            .setLabel(k < 1 ? 'Rút tiền (mở ít nhất 1 ô)' : `Rút ${num(mn.payoutOf(g))} Eira (${x(mn.currentMult(g))})`));
    } else {
        ctl.addComponents(
            new ButtonBuilder().setCustomId('mn:again').setEmoji('🔁').setStyle(ButtonStyle.Success).setDisabled(g.bet > bal)
                .setLabel(`Chơi lại (cược ${num(g.bet)}, ${g.mines} bom)`),
            new ButtonBuilder().setCustomId('mn:change').setEmoji('💣').setStyle(ButtonStyle.Secondary).setLabel('Đổi số bom'));
    }
    rows.push(ctl);
    return { embeds: [embed], components: rows };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0x9b59b6).setTitle('💣 Mine')
        .setDescription([
            '**Cách chơi:** `emine <cược> [số bom]`',
            'VD: `emine 5000 3`, `emine 5k 5`, `emine half 2`, `emine all 1`.',
            'Bỏ trống số bom (`emine 5000`) thì chọn bằng nút. Cược từ ' + `${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**Luật:** lưới 9 ô, giấu 1–8 quả bom. Mở ô 💎 an toàn thì hệ số tăng, mở trúng 💣 thì mất cược.',
            'Bấm **Rút tiền** lúc nào cũng được (sau khi mở ít nhất 1 ô). Mở hết ô an toàn sẽ tự rút hệ số cao nhất.',
            'Bom càng nhiều, rủi ro càng lớn, thưởng càng cao. Dù dừng ở ô nào, tỉ lệ hoàn vốn cũng là 97%.',
            '',
            '**Hệ số (nhận về trên 1 Eira cược):**',
            multTable(),
        ].join('\n'));
}

// Đọc tham số: `cược [bom]` hoặc `bom cược`. Trả về { betTok, minesTok }
function splitArgs(args) {
    const small = /^[1-8]$/;
    let [a, b] = args;
    if (b !== undefined && small.test(a) && !small.test(b)) [a, b] = [b, a];   // "emine 3 5000"
    return { betTok: a, minesTok: b };
}

module.exports = {
    name: 'mine',
    aliases: ['mines'],
    description: 'Mines: mở ô an toàn trên lưới 9 ô, tránh bom, rút tiền lúc nào cũng được',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });

        const { betTok, minesTok } = splitArgs(args);
        let mines = null;
        if (minesTok !== undefined) {
            if (!/^[1-8]$/.test(minesTok)) return msg.reply(`Số bom phải từ ${mn.MIN_MINES} đến ${mn.MAX_MINES}. VD: \`emine 5000 3\`.`);
            mines = Number(minesTok);
        }
        if (active.has(id)) return msg.reply('Bạn đang có một ván Mine chưa xong, hãy chơi nốt nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(betTok, bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `emine 5000 3`, `emine 5k 5`, `emine all 2`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);

        const round = { bet, mines, g: null, paid: false };

        // Vào ván: trừ cược, tạo ván. { ok, msg? }
        const startRound = () => {
            if (active.has(id)) return { ok: false, msg: '⚠️ Bạn đang có ván khác chưa xong.' };
            if (round.bet > getUser(id).eira || !stake(id, round.bet)) return { ok: false, msg: '⚠️ Không đủ Eira để chơi.' };
            active.add(id);
            try { round.g = mn.newGame(round.bet, round.mines); round.paid = false; } catch (e) { payOut(id, round.bet); active.delete(id); throw e; }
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
            if (mines !== null) {
                const r = startRound();
                if (!r.ok) return msg.reply(r.msg);
                sent = await msg.reply(view(id, round, note));
            } else {
                sent = await msg.reply(pickView(id, round, note));
            }
        } catch (err) {
            console.error('[mine]', err);
            if (round.g && !round.paid) { round.g.payout = round.g.bet; finish(); }   // lỗi trước khi hiện ván: hoàn cược
            return msg.reply('Có lỗi khi mở ván, mình đã hoàn lại tiền cược (nếu có). Thử lại nhé.').catch(() => {});
        }

        const col = sent.createMessageComponentCollector({
            idle: IDLE_MS,
            filter: (i) => {
                if (i.user.id !== id) {
                    i.reply({ content: 'Đây là ván của người khác nhé! Gõ `emine <cược> [số bom]` để tự chơi.', ephemeral: true }).catch(() => {});
                    return false;
                }
                return true;
            },
        });

        col.on('collect', async (i) => {
            try {
                const cid = String(i.customId);
                const g = round.g;
                let out = null;   // màn hình mới
                let msgNote = null;

                if (cid.startsWith('mn:b:')) {                     // chọn số bom (màn hình chọn)
                    if (g && !g.over) return void (await i.deferUpdate());
                    round.mines = Number(cid.slice(5));
                    const r = startRound();
                    out = r.ok ? view(id, round) : pickView(id, round, r.msg);
                } else if (cid === 'mn:change') {                  // quay lại màn hình chọn số bom
                    if (g && !g.over) return void (await i.deferUpdate());
                    round.g = null;
                    out = pickView(id, round);
                } else if (cid === 'mn:again') {                   // chơi lại cùng cược, cùng số bom
                    if (g && !g.over) return void (await i.deferUpdate());
                    const r = startRound();
                    out = r.ok ? view(id, round) : pickView(id, round, r.msg);
                } else if (cid.startsWith('mn:t:')) {              // mở ô
                    if (!g || g.over) return void (await i.deferUpdate());
                    mn.reveal(g, Number(cid.slice(5)));
                    if (g.over) finish();
                    out = view(id, round);
                } else if (cid === 'mn:cash') {                    // rút tiền
                    if (!g || g.over) return void (await i.deferUpdate());
                    if (!mn.cashOut(g)) msgNote = 'Hãy mở ít nhất 1 ô trước khi rút tiền.'; else finish();
                    out = view(id, round, msgNote);
                } else { return void (await i.deferUpdate()); }
                await i.update(out);
            } catch (err) {
                console.error('[mine]', err);
                i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
            }
        });

        col.on('end', async () => {
            try {
                const g = round.g;
                if (g && !g.over) {
                    // hết giờ: đã mở ≥1 ô thì tự rút tiền, chưa mở ô nào thì hoàn cược
                    if (!mn.cashOut(g)) { g.over = true; g.result = 'refund'; g.payout = g.bet; }
                    finish();
                    await sent.edit({ ...view(id, round, '⏰ Hết thời gian, tự động chốt ván.'), components: [] });
                } else {
                    await sent.edit({ components: [] });
                }
            } catch (err) {
                console.error('[mine]', err);
                active.delete(id);
            }
        });
    },
};