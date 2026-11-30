// utils/rouletteLogic.js: bánh xe "đen đỏ xanh lá" (không đụng database, không đụng Discord).
// Bánh xe 15 ô: 1 ô xanh lá, 7 ô đỏ, 7 ô đen xếp xen kẽ. Trúng đỏ / đen: nhận 2 lần cược (lãi 1:1). Trúng xanh lá: nhận 14 lần cược.
// Tỉ lệ hoàn vốn: đỏ = đen = 7/15 x 2 = 93,3%, xanh lá = 1/15 x 14 = 93,3% (nhà cái lời 6,67% mỗi ván).
const crypto = require('node:crypto');

// vị trí 0 là xanh lá, sau đó đỏ, đen, đỏ, đen... (7 đỏ, 7 đen)
const WHEEL = Array.from({ length: 15 }, (_, i) => (i === 0 ? 'green' : i % 2 === 1 ? 'red' : 'black'));
const PAYOUT = { red: 2, black: 2, green: 14 };   // tổng tiền nhận về trên 1 Eira cược khi trúng (đã gồm tiền cược)
const COLORS = {
    red:   { name: 'Đỏ',      emoji: '🔴' },
    black: { name: 'Đen',     emoji: '⚫' },
    green: { name: 'Xanh lá', emoji: '🟢' },
};

const VISIBLE = 9;    // số ô hiện trên dải màu (ô giữa là ô trúng)
const FRAMES = 12;    // số khung hình của hiệu ứng quay
// Thời gian chờ giữa các khung (ms): quay nhanh rồi chậm dần trước khi dừng. Discord giới hạn tốc độ sửa tin nhắn nên không nên nhanh hơn ~0,4 giây.
const FRAME_DELAYS = [450, 450, 500, 550, 650, 750, 900, 1050, 1250, 1500, 1800];

// Ô trúng (0..14), chọn bằng crypto cho công bằng
const spinSlot = () => crypto.randomInt(WHEEL.length);

// Vị trí ô giữa ở từng khung hình: mỗi khung dải màu trượt 1 ô, khung cuối dừng đúng ở ô trúng w
function centers(w, frames = FRAMES) {
    const n = WHEEL.length;
    return Array.from({ length: frames }, (_, k) => (((w - (frames - 1 - k)) % n) + n) % n);
}

// Dải màu: ô giữa nằm trong ngoặc vuông. VD: 🔴 ⚫ 🔴 ⚫ [🟢] ⚫ 🔴 ⚫ 🔴
function strip(center, visible = VISIBLE) {
    const half = Math.floor(visible / 2), n = WHEEL.length;
    const cells = [];
    for (let d = -half; d <= half; d++) {
        const e = COLORS[WHEEL[(((center + d) % n) + n) % n]].emoji;
        cells.push(d === 0 ? `[${e}]` : e);
    }
    return cells.join(' ');
}

// Tiền lãi/lỗ của một ván (số âm là thua). bet đã được kiểm tra đủ tiền.
function netOf(bet, pickedColor, slotColor) {
    return pickedColor === slotColor ? bet * (PAYOUT[pickedColor] - 1) : -bet;
}

// Nhận diện tên màu người chơi gõ: do/đỏ/red, den/đen/black, xanh/xanh lá/green
function parseColor(text) {
    const t = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd')
        .toLowerCase().replace(/[\s_\-]+/g, '');
    if (['do', 'red', 'r'].includes(t)) return 'red';
    if (['den', 'black', 'b'].includes(t)) return 'black';
    if (['xanh', 'xanhla', 'green', 'g', 'la', 'luc'].includes(t)) return 'green';
    return null;
}

module.exports = { WHEEL, PAYOUT, COLORS, VISIBLE, FRAMES, FRAME_DELAYS, spinSlot, centers, strip, netOf, parseColor };