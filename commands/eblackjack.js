// commands/eblackjack.js: đánh blackjack với nhà cái bằng Eira. Dùng `ebj <cược>` hoặc `eblackjack <cược>`.
//   ebj 5000 | ebj 5k | ebj 1.5m | ebj half (một nửa số dư) | ebj all (tất cả)
// Luật chơi nằm ở utils/blackjackLogic.js (đã kiểm thử), file này lo tiền, nút bấm và hiển thị.
// Tiền cược bị trừ ngay khi vào ván và trả lại (kèm tiền thắng) khi ván kết thúc. Nếu bot tắt giữa chừng,
// lần khởi động sau sẽ hoàn lại toàn bộ tiền cược của các ván dang dở (bảng bj_pending).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { raw, getUser, spend, addEira } = require('../utils/db');
const bj = require('../utils/blackjackLogic');
const { eira, num } = require('../utils/format');

const MIN_BET = 100;
const MAX_BET = 250_000;
const IDLE_MS = 90_000;   // quá thời gian này không bấm gì thì tự dằn và chốt ván

// ---------- tiền: trừ cược / trả thưởng, có ghi nhận ván dang dở để hoàn tiền nếu bot tắt ----------
raw.exec('CREATE TABLE IF NOT EXISTS bj_pending (user_id TEXT PRIMARY KEY, amount INTEGER NOT NULL)');
(function refundUnfinished() {
    const rows = raw.prepare('SELECT user_id, amount FROM bj_pending').all();
    if (!rows.length) return;
    raw.exec('BEGIN');
    try {
        for (const r of rows) addEira(r.user_id, r.amount);
        raw.exec('DELETE FROM bj_pending');
        raw.exec('COMMIT');
        console.log(`[blackjack] đã hoàn cược cho ${rows.length} ván dang dở khi bot khởi động lại`);
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
})();

// Trừ n Eira làm tiền cược (cộng dồn vào ván đang chơi). false nếu không đủ tiền.
function stake(id, n) {
    raw.exec('BEGIN');
    try {
        if (!spend(id, n)) { raw.exec('ROLLBACK'); return false; }
        raw.prepare(`INSERT INTO bj_pending (user_id, amount) VALUES (?, ?)
            ON CONFLICT(user_id) DO UPDATE SET amount = amount + excluded.amount`).run(id, n);
        raw.exec('COMMIT');
        return true;
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}
// Chốt ván: trả lại `returned` Eira (đã gồm cược) và xóa ghi nhận dang dở
function payOut(id, returned) {
    raw.exec('BEGIN');
    try {
        if (returned > 0) addEira(id, returned);
        raw.prepare('DELETE FROM bj_pending WHERE user_id = ?').run(id);
        raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
}

const active = new Set();   // người đang có ván chưa xong (mỗi người một ván)

// ---------- đọc số tiền cược: 5000, 5.000, 5k, 1.5m, 2tr, half, all ----------
function parseBet(text, balance) {
    const t = String(text || '').toLowerCase().replace(/\s+/g, '');
    if (t === 'all' || t === 'tatca') return { bet: balance, special: true };
    if (t === 'half' || t === 'nua' || t === '1/2') return { bet: Math.floor(balance / 2), special: true };
    let m = t.match(/^(\d+(?:[.,]\d+)?)(k|m|tr|b|ty)$/);
    if (m) return { bet: Math.round(parseFloat(m[1].replace(',', '.')) * { k: 1e3, m: 1e6, tr: 1e6, b: 1e9, ty: 1e9 }[m[2]]) };
    if (/^\d{1,3}(\.\d{3})+$/.test(t)) return { bet: Number(t.replace(/\./g, '')) };
    if (/^\d{1,3}(,\d{3})+$/.test(t)) return { bet: Number(t.replace(/,/g, '')) };
    if (/^\d+$/.test(t)) return { bet: Number(t) };
    return { bet: NaN };
}

// ---------- hiển thị ----------
const cardsText = (arr) => arr.map((c) => `\`${bj.cardText(c)}\``).join(' ');
function valueText(cards) {
    const v = bj.handValue(cards);
    return v.soft && v.total < 21 ? `${v.total} mềm` : String(v.total);
}
const signed = (n) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '±0');

const OUTCOME = {
    blackjack: (h) => `🎉 **BLACKJACK!** thắng 3:2, ${signed(h.returned - h.bet)}`,
    win: (h) => `✅ Thắng ${signed(h.returned - h.bet)}`,
    push: () => '🤝 Hòa, hoàn cược',
    lose: (h) => `❌ Thua ${signed(-h.bet)}`,
    bust: (h) => `💥 Quắc (quá 21), ${signed(-h.bet)}`,
};

function view(id, round, note) {
    const s = round.state;
    const bal = getUser(id).eira;
    const lines = [];
    if (note) lines.push(note, '');

    if (s.over) lines.push(`**Nhà cái** (${valueText(s.dealer)}): ${cardsText(s.dealer)}${s.dealer.length === 2 && bj.handValue(s.dealer).total === 21 ? ' · BLACKJACK' : ''}`);
    else lines.push(`**Nhà cái** (${bj.handValue([s.dealer[0]]).total}): \`${bj.cardText(s.dealer[0])}\` ❓`);

    s.hands.forEach((h, i) => {
        const label = s.hands.length > 1 ? `Bạn · tay ${i + 1}` : 'Bạn';
        const mark = !s.over && s.hands.length > 1 && i === s.active ? '▶ ' : '';
        const tag = bj.isNatural(h) ? ' · BLACKJACK' : h.doubled ? ' · gấp đôi' : '';
        lines.push(`${mark}**${label}** (${valueText(h.cards)}): ${cardsText(h.cards)}${tag} · cược ${num(h.bet)}`);
        if (s.over) lines.push(`　${OUTCOME[s.results.hands[i].outcome](s.results.hands[i])}`);
    });

    const staked = s.hands.reduce((a, h) => a + h.bet, 0);
    let color = 0x3498db;
    if (s.over) {
        const net = s.results.net;
        lines.push('', `<a:eira_coin:1574962469946925106> Tổng: **${signed(net)}** Eira · Số dư: ${eira(bal)}`);
        color = s.results.hands.some((h) => h.outcome === 'blackjack') ? 0xf1c40f : net > 0 ? 0x2ecc71 : net < 0 ? 0xe74c3c : 0x95a5a6;
    }
    const embed = new EmbedBuilder().setColor(color).setTitle(`🃏 Blackjack · cược ${num(staked)} Eira`).setDescription(lines.join('\n'));

    const btn = (cid, label, emoji, style, disabled = false) => new ButtonBuilder().setCustomId(cid).setLabel(label).setEmoji(emoji).setStyle(style).setDisabled(disabled);
    let row;
    if (!s.over) {
        const lg = bj.legal(s, bal);
        row = new ActionRowBuilder().addComponents(
            btn('bj:hit', 'Rút', '🃏', ButtonStyle.Primary),
            btn('bj:stand', 'Dằn', '✋', ButtonStyle.Success),
            btn('bj:double', 'Gấp đôi', '<a:eira_coin:1574962469946925106>', ButtonStyle.Secondary, !lg.double),
            btn('bj:split', 'Chia bài', '✂️', ButtonStyle.Secondary, !lg.split));
    } else {
        row = new ActionRowBuilder().addComponents(
            btn('bj:again', `Chơi lại (cược ${num(round.bet0)})`, '🔁', ButtonStyle.Success, round.bet0 > bal));
    }
    return { embeds: [embed], components: [row] };
}

function helpEmbed() {
    return new EmbedBuilder().setColor(0x3498db).setTitle('🃏 Blackjack')
        .setDescription([
            '**Cách chơi:** `ebj <cược>`, VD: `ebj 5000`, `ebj 5k`, `ebj 1.5m`, `ebj half` (một nửa số dư), `ebj all` (tất cả).',
            `Cược từ ${num(MIN_BET)} đến ${num(MAX_BET)} Eira.`,
            '',
            '**Luật:** gần 21 hơn nhà cái nhưng không quá 21 là thắng. J, Q, K tính 10, Át tính 1 hoặc 11.',
            '• **Blackjack** (Át + 10/J/Q/K ở 2 lá đầu) trả **3:2**. Thắng thường trả 1:1, hòa hoàn cược.',
            '• Nhà cái rút đến khi được 17 và **dằn ở mọi mức 17**.',
            '• **Gấp đôi**: ở 2 lá đầu, cược thêm bằng số đã cược, rút đúng 1 lá rồi dằn.',
            '• **Chia bài**: khi 2 lá cùng điểm (chia 1 lần), cược thêm bằng số đã cược. Chia hai con Át mỗi tay nhận 1 lá. 21 sau khi chia không tính là blackjack.',
            '• Không bấm gì trong 90 giây thì tự dằn.',
        ].join('\n'));
}

module.exports = {
    name: 'blackjack',
    aliases: ['bj'],
    description: 'Đánh blackjack với nhà cái bằng Eira',
    async run(msg, args) {
        const id = msg.author.id;
        if (!args.length) return msg.reply({ embeds: [helpEmbed()] });
        if (active.has(id)) return msg.reply('Bạn đang có một ván blackjack chưa xong, hãy chơi nốt nhé.');

        const bal = getUser(id).eira;
        let { bet, special } = parseBet(args[0], bal);
        if (!Number.isSafeInteger(bet)) return msg.reply('Số tiền cược không hợp lệ. VD: `ebj 5000`, `ebj 5k`, `ebj half`, `ebj all`.');
        let note = null;
        if (special && bet > MAX_BET) { bet = MAX_BET; note = `Cược tối đa là ${num(MAX_BET)} Eira nên mình đặt ${num(MAX_BET)}.`; }
        if (bet < MIN_BET) return msg.reply(`Cược tối thiểu là ${num(MIN_BET)} Eira.`);
        if (bet > MAX_BET) return msg.reply(`Cược tối đa là ${num(MAX_BET)} Eira.`);
        if (bet > bal) return msg.reply(`Bạn chỉ có ${eira(bal)}, không đủ để cược ${num(bet)}.`);
        if (!stake(id, bet)) return msg.reply('Không đủ Eira để cược.');

        active.add(id);
        const round = { bet0: bet, state: null };
        const finish = () => { payOut(id, round.state.results.returned); active.delete(id); };
        let sent;
        try {
            round.state = bj.start(bet, bj.newShoe());
            if (round.state.over) finish();
            sent = await msg.reply(view(id, round, note));
        } catch (err) {
            console.error('[blackjack]', err);
            if (active.has(id)) { payOut(id, bet); active.delete(id); }   // lỗi trước khi chốt: hoàn cược
            return msg.reply('Có lỗi khi mở ván, mình đã hoàn lại tiền cược. Thử lại nhé.').catch(() => {});
        }

        const col = sent.createMessageComponentCollector({
            idle: IDLE_MS,
            filter: (i) => {
                if (i.user.id !== id) {
                    i.reply({ content: 'Đây là ván của người khác nhé! Gõ `ebj <cược>` để tự chơi.', ephemeral: true }).catch(() => {});
                    return false;
                }
                return true;
            },
        });

        col.on('collect', async (i) => {
            try {
                const s = round.state;
                let msgNote = null;
                if (s.over) {
                    // ván cũ đã xong, chỉ còn nút "Chơi lại"
                    if (i.customId === 'bj:again') {
                        if (active.has(id)) msgNote = 'Bạn đang có ván khác chưa xong.';
                        else if (!stake(id, round.bet0)) msgNote = 'Không đủ Eira để chơi lại.';
                        else {
                            active.add(id);
                            round.state = bj.start(round.bet0, bj.newShoe());
                            if (round.state.over) finish();
                        }
                    }
                } else {
                    const cur = s.hands[s.active];
                    const lg = bj.legal(s, getUser(id).eira);
                    switch (i.customId) {
                        case 'bj:hit': bj.hit(s); break;
                        case 'bj:stand': bj.stand(s); break;
                        case 'bj:double':
                            if (lg.double && stake(id, cur.bet)) bj.doubleDown(s); else msgNote = 'Không đủ Eira để gấp đôi.';
                            break;
                        case 'bj:split':
                            if (lg.split && stake(id, cur.bet)) bj.split(s); else msgNote = 'Không thể chia bài.';
                            break;
                        default: break;
                    }
                    if (s.over) finish();
                }
                await i.update(view(id, round, msgNote));
            } catch (err) {
                console.error('[blackjack]', err);
                i.reply({ content: 'Có lỗi, thử lại nhé.', ephemeral: true }).catch(() => {});
            }
        });

        col.on('end', async () => {
            try {
                const s = round.state;
                if (!s.over) {
                    // hết giờ: tự dằn các tay còn lại, chốt ván
                    while (!s.over) bj.stand(s);
                    finish();
                    await sent.edit({ ...view(id, round, '⏰ Hết thời gian, tự động dằn.'), components: [] });
                } else {
                    await sent.edit({ components: [] });
                }
            } catch (err) {
                console.error('[blackjack]', err);
                if (active.has(id)) active.delete(id);
            }
        });
    },
};