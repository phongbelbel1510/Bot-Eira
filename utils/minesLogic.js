// utils/minesLogic.js: luật Mines trên lưới 9 ô (3x3), không đụng database, không đụng Discord.
// Người chơi chọn số bom (1-8). Mở một ô an toàn thì hệ số tăng, mở trúng bom thì mất cược. Rút tiền lúc nào cũng được (sau khi mở ít nhất 1 ô).
// Hệ số công bằng theo xác suất: mult(k) = RTP / P(mở k ô liên tiếp đều an toàn) = RTP x Π (9-i)/(9-bom-i).
// Nên dù người chơi dừng ở ô thứ mấy, kỳ vọng nhận lại luôn bằng RTP x tiền cược (RTP 97%, nhà cái lời 3%).
const crypto = require('node:crypto');

const TILES = 9;
const MIN_MINES = 1;
const MAX_MINES = 8;
const RTP = 0.97;

// Tổng tiền nhận về trên 1 Eira cược sau khi mở `safe` ô an toàn
function multiplier(mines, safe) {
    let m = RTP;
    for (let i = 0; i < safe; i++) m *= (TILES - i) / (TILES - mines - i);
    return m;
}

// Vị trí bom ngẫu nhiên (crypto), `mines` ô khác nhau trong 0..8
function randomBombs(mines) {
    const idx = Array.from({ length: TILES }, (_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    return idx.slice(0, mines).sort((a, b) => a - b);
}

// Ván mới. bombs có thể truyền vào (để kiểm thử), mặc định ngẫu nhiên.
function newGame(bet, mines, bombs = randomBombs(mines)) {
    return { bet, mines, bombs: new Set(bombs), revealed: new Set(), over: false, result: null, hit: null, payout: 0 };
}

const safeTotal = (g) => TILES - g.mines;
const currentMult = (g) => multiplier(g.mines, g.revealed.size);
const payoutOf = (g, safe = g.revealed.size) => Math.floor(g.bet * multiplier(g.mines, safe));

// Xác suất ô tiếp theo an toàn (chọn ngẫu nhiên trong các ô chưa mở)
const nextSafeChance = (g) => (safeTotal(g) - g.revealed.size) / (TILES - g.revealed.size);

// Mở ô idx. Trả về 'bomb' | 'safe' | 'clear' (mở hết ô an toàn, tự rút tiền) | 'ignored'
function reveal(g, idx) {
    if (g.over || !Number.isInteger(idx) || idx < 0 || idx >= TILES || g.revealed.has(idx)) return 'ignored';
    if (g.bombs.has(idx)) {
        g.over = true; g.result = 'bust'; g.hit = idx; g.payout = 0;
        return 'bomb';
    }
    g.revealed.add(idx);
    if (g.revealed.size === safeTotal(g)) {
        g.over = true; g.result = 'clear'; g.payout = payoutOf(g);
        return 'clear';
    }
    return 'safe';
}

// Rút tiền (chỉ khi đã mở ít nhất 1 ô). Trả về true nếu rút được.
function cashOut(g) {
    if (g.over || g.revealed.size < 1) return false;
    g.over = true; g.result = 'cashout'; g.payout = payoutOf(g);
    return true;
}

module.exports = { TILES, MIN_MINES, MAX_MINES, RTP, multiplier, randomBombs, newGame, safeTotal, currentMult, payoutOf, nextSafeChance, reveal, cashOut };