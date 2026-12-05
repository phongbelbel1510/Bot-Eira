// utils/horseLogic.js: đua ngựa 4 con (không đụng database, không đụng Discord).
// Mỗi con có tỉ lệ thắng riêng và hệ số trả riêng (con thắng nhiều thì trả ít, con thắng ít thì trả nhiều). Đặt cược vào một con:
// con đó về nhất thì nhận hệ số x (x = tổng tiền nhận về trên 1 Eira cược, đã gồm cược), không thì mất cược.
//   Xích Thố 40% x2,3 · Bạch Long 30% x3,1 · Hắc Phong 20% x4,6 · Kim Lân 10% x9,3  -> tỉ lệ hoàn vốn 92-93% mỗi con.
// Thứ hạng cả 4 con và quỹ đạo chạy được quyết định trước, rồi mới chạy hiệu ứng đua.
const crypto = require('node:crypto');

const HORSES = [
    { n: 1, name: 'Xích Thố', emoji: '🔴', weight: 40, mult: 2.3 },
    { n: 2, name: 'Bạch Long', emoji: '⚪', weight: 30, mult: 3.1 },
    { n: 3, name: 'Hắc Phong', emoji: '⚫', weight: 20, mult: 4.6 },
    { n: 4, name: 'Kim Lân', emoji: '🟡', weight: 10, mult: 9.3 },
];
const TOTAL_WEIGHT = HORSES.reduce((s, h) => s + h.weight, 0);   // 100

const TRACK = 10;     // độ dài đường đua (số ô); ô thứ TRACK là vạch đích
const FRAMES = 9;     // số khung hình trước kết quả: khung 0 là xuất phát, khung FRAMES là kết quả cuối
// Thời gian chờ (ms) trước khung 1..FRAMES, chậm dần ở đoạn cuối. Không nên nhanh hơn ~0,4 giây vì Discord giới hạn tốc độ sửa tin nhắn.
const FRAME_DELAYS = [600, 600, 650, 700, 750, 800, 900, 1000, 1300];

// Thứ tự về đích (mảng chỉ số 0..3, con về nhất đứng đầu). Con về nhất chọn theo tỉ lệ thắng, các hạng sau chọn tiếp theo trọng số.
// rng(n) trả về số nguyên 0..n-1 (mặc định crypto; có thể thay khi kiểm thử).
function draw(rng = (n) => crypto.randomInt(n)) {
    const left = HORSES.map((_, i) => i);
    const order = [];
    while (left.length) {
        let u = rng(left.reduce((s, i) => s + HORSES[i].weight, 0));
        let pick = left[left.length - 1];
        for (const i of left) { if (u < HORSES[i].weight) { pick = i; break; } u -= HORSES[i].weight; }
        order.push(pick);
        left.splice(left.indexOf(pick), 1);
    }
    return order;
}

// Tiền lãi/lỗ: con đặt thắng thì nhận floor(cược x hệ số) trừ tiền cược, thua thì -cược
function netOf(bet, pick, winner) {
    return pick === winner ? Math.floor(bet * HORSES[pick].mult) - bet : -bet;
}

// Quỹ đạo đua: positions[k][i] = vị trí (0..TRACK) của con thứ i ở khung k, k = 0..FRAMES.
// Cuối cùng con về nhất ở vạch đích, các con sau hụt lại 1-2 ô, 0-2 ô, 0-2 ô theo thứ hạng. Mỗi con chạy với nhịp ngẫu nhiên riêng
// nên vị trí dẫn đầu đổi liên tục. Vị trí không bao giờ lùi và chỉ khung cuối cùng mới có con chạm vạch đích.
function trajectories(order, rnd = Math.random) {
    const target = new Array(HORSES.length);
    let t = TRACK;
    order.forEach((horse, rank) => {
        if (rank === 0) { target[horse] = TRACK; return; }
        t -= rank === 1 ? 1 + Math.floor(rnd() * 2) : Math.floor(rnd() * 3);
        target[horse] = Math.max(1, t);
    });
    const frames = Array.from({ length: FRAMES + 1 }, () => new Array(HORSES.length).fill(0));
    for (let i = 0; i < HORSES.length; i++) {
        const w = Array.from({ length: FRAMES }, () => 0.4 + rnd() * 1.2);
        const sum = w.reduce((a, b) => a + b, 0);
        let cum = 0;
        for (let k = 1; k < FRAMES; k++) { cum += w[k - 1]; frames[k][i] = Math.floor((target[i] * cum) / sum); }
        frames[FRAMES][i] = target[i];
    }
    return frames;
}

module.exports = { HORSES, TRACK, FRAMES, FRAME_DELAYS, draw, netOf, trajectories };