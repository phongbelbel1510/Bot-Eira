// utils/slotLogic.js: máy quay hình 3 cuộn (lệnh es). Không đụng database, không đụng Discord.
// Ba hình giống nhau là ăn: hình thường nhận x2, hình đặc biệt (7️⃣ 💎) nhận x3 (x = tổng tiền nhận về trên 1 Eira cược, đã gồm cược).
// Kết quả được quyết định trước bằng bảng xác suất rồi mới chạy hiệu ứng quay. Cách này giữ tỉ lệ thắng hợp lý:
// nếu 3 cuộn quay độc lập thì chỉ ăn khi 3 hình giống nhau với x2 / x3 sẽ chỉ hoàn vốn 5-30%, ai chơi cũng mất gần hết tiền.
//   Mỗi hình thường (5 hình):   7,2% ra ba hình giống nhau  -> tổng 36%, nhận x2
//   Mỗi hình đặc biệt (2 hình): 3,5% ra ba hình giống nhau  -> tổng  7%, nhận x3
//   Còn lại 57%: thua (ba hình ngẫu nhiên nhưng không giống hệt nhau)
// Tỉ lệ hoàn vốn = 0,36 x 2 + 0,07 x 3 = 93% (nhà cái lời 7%).
const crypto = require('node:crypto');

const NORMAL = ['🍒', '🍋', '🍇', '🍉', '🔔'];
const SPECIAL = ['7️⃣', '💎'];
const SYMBOLS = [...NORMAL, ...SPECIAL];
const PAYOUT = { normal: 2, special: 3 };

const TOTAL = 1000;        // xác suất tính theo phần nghìn
const W_NORMAL = 72;       // mỗi hình thường
const W_SPECIAL = 35;      // mỗi hình đặc biệt

// Số cuộn đã dừng ở từng khung hình (khung cuối là màn hình kết quả, cả 3 cuộn đã dừng)
const STOPPED = [0, 0, 0, 0, 1, 1, 2, 2];
// Thời gian chờ (ms) trước khung 1..7 và trước kết quả. Không nên nhanh hơn ~0,4 giây vì Discord giới hạn tốc độ sửa tin nhắn.
const FRAME_DELAYS = [450, 450, 450, 600, 500, 800, 600, 1200];

// Quay một ván. rng(n) trả về số nguyên 0..n-1 (mặc định dùng crypto; có thể thay khi kiểm thử).
// Trả về { kind: 'normal' | 'special' | 'lose', symbols: [a, b, c], mult }
function draw(rng = (n) => crypto.randomInt(n)) {
    let u = rng(TOTAL);
    for (const s of NORMAL) { if (u < W_NORMAL) return { kind: 'normal', symbols: [s, s, s], mult: PAYOUT.normal }; u -= W_NORMAL; }
    for (const s of SPECIAL) { if (u < W_SPECIAL) return { kind: 'special', symbols: [s, s, s], mult: PAYOUT.special }; u -= W_SPECIAL; }
    // thua: ba hình ngẫu nhiên, loại trường hợp giống hệt nhau (thử tối đa 20 lần, rồi ép đổi hình thứ ba để chắc chắn không treo)
    let symbols;
    for (let tries = 0; tries < 20; tries++) {
        symbols = [0, 1, 2].map(() => SYMBOLS[rng(SYMBOLS.length)]);
        if (!(symbols[0] === symbols[1] && symbols[1] === symbols[2])) return { kind: 'lose', symbols, mult: 0 };
    }
    symbols[2] = SYMBOLS[(SYMBOLS.indexOf(symbols[0]) + 1) % SYMBOLS.length];
    return { kind: 'lose', symbols, mult: 0 };
}

// Tiền lãi/lỗ của một ván: ăn x2 thì +1 lần cược, x3 thì +2 lần cược, thua thì -cược
const netOf = (bet, outcome) => (outcome.mult > 0 ? bet * (outcome.mult - 1) : -bet);

const isSpecial = (sym) => SPECIAL.includes(sym);
const randomSymbol = () => SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];   // chỉ để hiệu ứng quay

// Hình hiển thị ở một khung đang quay: các cuộn đã dừng giữ đúng hình kết quả, cuộn chưa dừng hiện hình nhảy loạn.
// Không bao giờ để khung đang quay trông như "ba hình giống nhau" (tránh gây hiểu lầm là trúng rồi lại thua).
function spinFrame(finalSymbols, stopped, rnd = randomSymbol) {
    const shown = finalSymbols.map((s, j) => (j < stopped ? s : rnd()));
    if (stopped < 3 && shown[0] === shown[1] && shown[1] === shown[2]) {
        shown[2] = SYMBOLS[(SYMBOLS.indexOf(shown[2]) + 1) % SYMBOLS.length];   // cuộn cuối luôn là cuộn đang quay khi stopped < 3
    }
    return shown;
}

// Dòng hiển thị: chỉ có các ô trong ngoặc vuông, mỗi cuộn một ô. VD: [🍒]  [🍋]  [7️⃣]
const line = (symbols) => symbols.map((s) => `[${s}]`).join('  ');

module.exports = { NORMAL, SPECIAL, SYMBOLS, PAYOUT, STOPPED, FRAME_DELAYS, draw, netOf, isSpecial, randomSymbol, spinFrame, line };