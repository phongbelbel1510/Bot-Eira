// utils/taixiuLogic.js: luật Tài Xỉu (không đụng database, không đụng Discord).
// 3 xúc xắc: tổng 11-17 là TÀI, tổng 4-10 là XỈU. BỘ BA (3 xúc xắc giống nhau, kể cả 4-4-4, 5-5-5, 2-2-2, 3-3-3...) thì
// nhà cái ăn cả hai cửa. Thắng trả 1:1. Mỗi cửa thắng 105/216 = 48,61%, bộ ba 6/216 = 2,78% nên tỉ lệ hoàn vốn 97,2%.
const crypto = require('node:crypto');

const SIDES = {
    tai: { name: 'Tài', emoji: '🔺', range: '11–17' },
    xiu: { name: 'Xỉu', emoji: '🔻', range: '4–10' },
};
// Thời gian chờ (ms) trước khung 1..5 và trước khung kết quả. Không nên nhanh hơn ~0,4 giây vì Discord giới hạn tốc độ sửa tin nhắn.
const FRAME_DELAYS = [500, 500, 550, 700, 1000, 1400];

// Tung 3 xúc xắc bằng crypto cho công bằng
const roll = () => [0, 1, 2].map(() => crypto.randomInt(1, 7));

// { sum, triple, result: 'tai' | 'xiu' | 'triple' }
function classify(dice) {
    const sum = dice[0] + dice[1] + dice[2];
    const triple = dice[0] === dice[1] && dice[1] === dice[2];
    return { sum, triple, result: triple ? 'triple' : sum >= 11 ? 'tai' : 'xiu' };
}

// Tiền lãi/lỗ của một ván: thắng +bet, thua (kể cả bộ ba) -bet
const netOf = (bet, pick, dice) => (classify(dice).result === pick ? bet : -bet);

// Nhận diện cửa người chơi gõ: tai/tài/t, xiu/xỉu/x
function parseSide(text) {
    const t = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd')
        .toLowerCase().replace(/[\s_\-]+/g, '');
    if (['tai', 't'].includes(t)) return 'tai';
    if (['xiu', 'x'].includes(t)) return 'xiu';
    return null;
}

module.exports = { SIDES, FRAME_DELAYS, roll, classify, netOf, parseSide };