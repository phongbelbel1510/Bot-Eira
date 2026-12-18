// Dữ liệu chuồng trại (echuong): 5 loài vật nuôi, giá mua, sản phẩm định kỳ (trứng / len / sữa), thời gian và giá bán thịt.
//
// Cách một con vật lớn lên:
//   1. Mua về (không cần cấp, không cần XP). Con vật có sản phẩm: sau `intervalMs` là thu được lứa 1.
//   2. Mỗi lứa thu xong, `intervalMs` sau mới có lứa kế tiếp (tính từ lúc BẠN THU, không phải từ lúc đủ giờ).
//   3. Thu hết `rounds` lứa thì cần thêm `finishMs` nữa mới bán được (bán thịt). Con vật không có sản phẩm (heo) chỉ cần đợi `finishMs` từ lúc mua.
//   4. Bán xong con vật biến mất và ô chuồng được trống để nuôi con mới.
// Sản phẩm thu được quy ra Eira ngay (không có kho hàng); thịt cũng quy ra Eira khi bán.
//
// Cân bằng: lãi mỗi giờ mỗi ô tăng dần theo giá con vật (gà ~800, vịt ~1.100, heo ~2.200, cừu ~2.300, bò ~3.000 Eira/giờ/ô khi thu đúng giờ).
// Khu vườn lãi 1.200 đến 3.500 Eira/giờ/ô nhưng phải canh 10 phút đến 6 giờ một lần, còn vật nuôi chu kỳ dài (3 đến 13 giờ) nên ít phải canh hơn.
const H = 3600_000;

const MAX_SLOTS = 6;      // một chuồng tối đa 6 con (loài nào cũng được, lẫn loài cũng được)
const START_SLOTS = 3;    // ban đầu có 3 ô
// Giá mở ô thứ 4, 5, 6 (Eira)
const SLOT_PRICE = [80_000, 250_000, 700_000];

const SPECIES = [
    { key: 'ga',  name: 'Gà',  emoji: '🐔', kind: 'gia cầm', price: 1_500, alias: ['ga', 'chicken'],
      produce: { name: 'trứng', emoji: '🥚', rounds: 2, intervalMs: 1 * H, value: 700 }, finishMs: 1 * H, meat: 2_500 },
    { key: 'vit', name: 'Vịt', emoji: '🦆', kind: 'gia cầm', price: 3_500, alias: ['vit', 'duck'],
      produce: { name: 'trứng vịt', emoji: '🥚', rounds: 2, intervalMs: 1.5 * H, value: 1_500 }, finishMs: 1.5 * H, meat: 5_500 },
    { key: 'heo', name: 'Heo', emoji: '🐖', kind: 'gia súc', price: 8_000, alias: ['heo', 'lon', 'pig'],
      produce: null, finishMs: 5 * H, meat: 19_000 },
    { key: 'cuu', name: 'Cừu', emoji: '🐑', kind: 'gia súc', price: 15_000, alias: ['cuu', 'sheep'],
      produce: { name: 'len', emoji: '🧶', rounds: 2, intervalMs: 3 * H, value: 6_500 }, finishMs: 3 * H, meat: 23_000 },
    { key: 'bo',  name: 'Bò',  emoji: '🐄', kind: 'gia súc', price: 30_000, alias: ['bo', 'cow'],
      produce: { name: 'sữa', emoji: '🥛', rounds: 3, intervalMs: 3 * H, value: 9_000 }, finishMs: 4 * H, meat: 42_000 },
];

const byKey = new Map(SPECIES.map((s) => [s.key, s]));

// Tổng thời gian từ lúc mua đến lúc bán được, nếu lần nào cũng thu đúng giờ
const cycleMs = (sp) => (sp.produce ? sp.produce.rounds * sp.produce.intervalMs : 0) + sp.finishMs;
// Tổng tiền thu được trong cả vòng đời (sản phẩm + thịt)
const revenue = (sp) => (sp.produce ? sp.produce.rounds * sp.produce.value : 0) + sp.meat;
// Lãi mỗi giờ mỗi ô khi thu đúng giờ
const profitPerHour = (sp) => (revenue(sp) - sp.price) / (cycleMs(sp) / H);

function findSpecies(text, norm) {
    const k = norm(String(text ?? ''));
    if (!k) return null;
    return SPECIES.find((s) => s.key === k || s.alias.includes(k) || norm(s.name) === k) || null;
}

module.exports = { H, MAX_SLOTS, START_SLOTS, SLOT_PRICE, SPECIES, byKey, cycleMs, revenue, profitPerHour, findSpecies };