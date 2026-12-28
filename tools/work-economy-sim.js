// tools/work-economy-sim.js: MÔ PHỎNG cân bằng tiền lương của `ework` so với câu cá và chi phí nâng cần câu.
// Không đụng database, chỉ đọc dữ liệu và chạy ngẫu nhiên. Chạy từ thư mục gốc của bot:
//     node tools/work-economy-sim.js            dùng bảng lương hiện tại trong data/jobs.js
//     node tools/work-economy-sim.js 1.5        thử nhân toàn bộ lương lên 1,5 lần
//     node tools/work-economy-sim.js 0.7        thử giảm lương còn 70%
//
// Mô hình (đơn giản hóa, đủ để so sánh các bảng lương với nhau):
//   • Người chơi dồn MỌI thu nhập vào nâng cần câu. Câu cá ở vùng tốt nhất đã mở khóa.
//   • "Nhẹ nhàng": 40 lần câu và 24 ca làm việc mỗi ngày. "Chăm câu": 300 lần câu và 60 ca mỗi ngày.
//   • Chi phí nâng cấp = phí Eira + vật liệu quy theo giá shop (ghép 10 món bậc k thành 1 món bậc k+1).
// Đọc kết quả: "lương chiếm" là phần thu nhập đến từ lương. Mục tiêu hợp lý: nhẹ nhàng ~10 đến 20% (đỡ áp lực tiền), chăm câu <= ~6% (không đẩy lạm phát).
const R = require('../data/rods');
const U = require('../data/upgrades');
const M = require('../data/materials');
const J = require('../data/jobs');
const F = require('../utils/fishing');

const factor = Number(process.argv[2] || 1);
if (!(factor > 0)) { console.error('Hệ số lương phải là số dương, vd: node tools/work-economy-sim.js 1.5'); process.exit(1); }
const wages = J.LEVELS.map((l) => Math.round(l.wage * factor));

const zoneAt = (l) => { let z = R.ZONES[0].key; for (const q of R.ZONES) if ((q.minLevel || 0) <= l) z = q.key; return z; };
const tierPrice = (t) => M.TIER1_PRICE * 10 ** (t - 1);
const upCost = (L) => U.eiraCost(L) + U.requirement(L).items.reduce((s, it) => s + it.qty * tierPrice(it.tier), 0);

// Giá trị trung bình một lần câu theo cấp (mẫu ngẫu nhiên)
const SAMPLES = 15000;
const EV = [0];
for (let L = 1; L <= R.MAX_LEVEL; L++) {
    let sum = 0; const z = zoneAt(L);
    for (let i = 0; i < SAMPLES; i++) sum += F.rollCatch(L, z).value;
    EV[L] = sum / SAMPLES;
}

function sim(w, casts, shifts, days = 400) {
    let rod = 1, carry = 0, done = 0, lvl = 0, workTot = 0, fishTot = 0, d100 = null;
    const hist = [];
    for (let d = 1; d <= days; d++) {
        let workD = 0;
        for (let s = 0; s < shifts; s++) { workD += w[lvl]; done++; if (done >= J.WORKS_PER_LEVEL && lvl < w.length - 1) { lvl++; done -= J.WORKS_PER_LEVEL; } }
        const fishD = casts * EV[rod];
        workTot += workD; fishTot += fishD; carry += workD + fishD;
        while (rod < R.MAX_LEVEL && carry >= upCost(rod + 1)) { carry -= upCost(rod + 1); rod++; }
        if (rod >= R.MAX_LEVEL && d100 === null) d100 = d;
        hist.push({ d, rod, lvl: lvl + 1, work: workD, fish: fishD });
    }
    return { d100, share: workTot / (workTot + fishTot), hist };
}

const f = (n) => Math.round(n).toLocaleString('vi-VN');
let total = 0; for (let L = 1; L <= R.MAX_LEVEL; L++) total += upCost(L);
console.log(`Bảng lương (x${factor}): ${wages.map(f).join(' · ')} Eira/ca`);
console.log(`Làm đều mỗi ${J.COOLDOWN_MS / 60000} phút: ${f(wages[0] * 12)} Eira/giờ ở cấp 1, ${f(wages.at(-1) * 12)} Eira/giờ ở cấp cuối (trần ${f(wages.at(-1) * 288)} Eira/ngày nếu bấm cả ngày)`);
console.log(`Câu cá: ${f(EV[1])} Eira/lần ở cấp 1 · ${f(EV[50])} ở cấp 50 · ${f(EV[100])} ở cấp 100. Tổng chi phí nâng cần tới cấp 100: ${f(total)} Eira\n`);

const none = Array(wages.length).fill(0);
const arche = [['nhẹ nhàng', 40, 24], ['chăm câu', 300, 60]];
for (const [name, casts, shifts] of arche) {
    const base = sim(none, casts, 0), r = sim(wages, casts, shifts);
    console.log(`${name.padEnd(10)} (${casts} lần câu + ${shifts} ca/ngày): lên cần cấp 100 sau ${r.d100} ngày thay vì ${base.d100} ngày (rút ${Math.round((1 - r.d100 / base.d100) * 100)}%), lương chiếm ${Math.round(r.share * 100)}% tổng thu nhập`);
    for (const d of [3, 10, 30, 60, 100]) {
        const x = r.hist[Math.min(d, r.hist.length) - 1];
        console.log(`   ngày ${String(d).padStart(3)}: cần câu cấp ${String(x.rod).padStart(3)}, lương cấp ${String(x.lvl).padStart(2)}, lương ${f(x.work).padStart(9)}/ngày so với câu cá ${f(x.fish).padStart(10)}/ngày (lương chiếm ${Math.round((x.work / (x.work + x.fish)) * 100)}%)`);
    }
}