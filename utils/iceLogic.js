// utils/iceLogic.js: luật "Vỡ băng" (không đụng database, không đụng Discord).
// 8 ô băng xếp 2 hàng x 4 cột. Chim cánh cụt đi từ trái sang phải, mỗi bước (mỗi cột) phải chọn ô băng ở hàng trên hoặc hàng dưới:
// trong 2 ô của mỗi cột có đúng 1 ô băng vỡ. Chọn trúng ô vỡ thì ô băng biến mất, chim chìm và thua. Qua hết 4 cột thì thắng lớn nhất.
// Có thể dừng lại để rút tiền sau mỗi bước (sau khi đã đi ít nhất 1 bước).
// Hệ số công bằng theo xác suất: mult(k) = RTP x 2^k (mỗi bước sống sót 50%). RTP 97%, nhà cái lời 3%, dù dừng ở bước nào.
const crypto = require('node:crypto');

const ROWS = 2;
const COLS = 4;
const RTP = 0.97;
const STEP_DELAY_MS = 700;   // thời gian "rắc rắc..." hồi hộp trước khi lộ kết quả mỗi bước (không liên quan kết quả)

// Tổng tiền nhận về trên 1 Eira cược sau khi đã đi qua `steps` cột an toàn
const multiplier = (steps) => RTP * 2 ** steps;

// Với mỗi cột, hàng nào (0 = trên, 1 = dưới) là ô vỡ. Chọn bằng crypto.
const randomBad = () => Array.from({ length: COLS }, () => crypto.randomInt(ROWS));

// Chỉ số ô trên bàn: hàng * 4 + cột
const tileIndex = (row, col) => row * COLS + col;

function newGame(bet, bad = randomBad()) {
    return { bet, bad, step: 0, path: [], over: false, result: null, hit: null, payout: 0 };
}

const payoutOf = (g, steps = g.step) => Math.floor(g.bet * multiplier(steps));
const currentMult = (g) => multiplier(g.step);

// Bước lên ô ở hàng `row` của cột hiện tại. Trả về 'broken' | 'safe' | 'cross' (qua hết, tự rút) | 'ignored'
function choose(g, row) {
    if (g.over || (row !== 0 && row !== 1)) return 'ignored';
    const col = g.step;
    if (g.bad[col] === row) {
        g.over = true; g.result = 'bust'; g.hit = tileIndex(row, col); g.payout = 0;
        return 'broken';
    }
    g.path.push(row);
    g.step++;
    if (g.step === COLS) {
        g.over = true; g.result = 'cross'; g.payout = payoutOf(g);
        return 'cross';
    }
    return 'safe';
}

// Dừng lại rút tiền (chỉ khi đã đi ít nhất 1 bước)
function cashOut(g) {
    if (g.over || g.step < 1) return false;
    g.over = true; g.result = 'cashout'; g.payout = payoutOf(g);
    return true;
}

module.exports = { ROWS, COLS, RTP, STEP_DELAY_MS, multiplier, randomBad, tileIndex, newGame, payoutOf, currentMult, choose, cashOut };