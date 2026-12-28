// Dữ liệu LÀM VIỆC (ework).
//
// Luật:
//   • Mỗi người làm được MỘT ca mỗi COOLDOWN_MS (5 phút), không giới hạn số ca mỗi ngày.
//   • Mỗi ca là MỘT VIỆC NGẪU NHIÊN rút từ kho TASKS. Việc làm không phụ thuộc cấp và không ảnh hưởng tiền.
//   • Làm đủ WORKS_PER_LEVEL ca ở cấp hiện tại thì LÊN CẤP. Số ca này CỐ ĐỊNH, giống nhau cho mọi cấp và mọi người chơi.
//     Lên cấp chỉ làm LƯƠNG MỖI CA TĂNG (không đổi gì khác). Ca cuối cùng của cấp vẫn trả lương cũ, lương mới tính từ ca sau.
//
// Cân bằng (đo bằng mô phỏng trên dữ liệu thật của bot; xem lại hoặc thử hệ số khác bằng `node tools/work-economy-sim.js [hệ số]`):
//   • Câu cá ra ~2.300 Eira/lần ở cấp 1 tới ~13.500 Eira/lần ở cấp 100. Tổng chi phí nâng cần câu từ cấp 1 tới 100 là ~47,5 triệu Eira
//     (33,5 triệu phí Eira + 14 triệu vật liệu quy theo giá shop). Người câu nhẹ nhàng (~40 lần/ngày) mất ~131 ngày.
//   • Bảng lương này nhằm GIẢM ÁP LỰC TIỀN khi nâng cần câu và đầu tư cổ phiếu mà chỉ gây LẠM PHÁT NHẸ:
//       - người chơi nhẹ nhàng (40 lần câu + 24 ca/ngày): lương chiếm ~16% thu nhập, rút ngắn ~19% thời gian lên cần cấp 100 (132 → 107 ngày);
//       - người chơi chăm câu cá (300 lần câu + 60 ca/ngày): lương chỉ chiếm ~5% thu nhập, gần như không đẩy lạm phát.
//   • Làm đều mỗi 5 phút được 12 ca/giờ: cấp 1 ~6.000 Eira/giờ, cấp cao nhất ~45.000 Eira/giờ. Trần mỗi người ở cấp cao nhất nếu bấm đều cả ngày
//     (288 ca) là ~1.080.000 Eira/ngày, nhỏ hơn thu nhập câu cá của người chơi chăm. Câu cá vẫn là nguồn thu lớn nhất.
//   • Mỗi ca nhận ngẫu nhiên quanh mức `wage` (±SPREAD), trung bình vẫn bằng `wage` nên các số trên tính theo `wage`.
//   • Đi hết thang cần TOTAL_TO_TOP ca (270 ca, ~22,5 giờ chờ liên tục), chơi nhẹ nhàng thì mất 1 đến 2 tuần.
// Muốn giảm / tăng lạm phát: nhân toàn bộ cột `wage` với một hệ số (chạy lại mô phỏng để kiểm tra).
const COOLDOWN_MS = 5 * 60_000;
const WORKS_PER_LEVEL = 30;

// Chỉ khác nhau ở tên cấp và lương mỗi ca (`wage` là mức trung bình)
const LEVELS = [
    { name: 'Tập sự', wage: 500 },
    { name: 'Học việc', wage: 625 },
    { name: 'Nhân viên', wage: 800 },
    { name: 'Nhân viên giỏi', wage: 1_000 },
    { name: 'Thợ lành nghề', wage: 1_250 },
    { name: 'Chuyên viên', wage: 1_550 },
    { name: 'Chuyên gia', wage: 1_950 },
    { name: 'Trưởng nhóm', wage: 2_400 },
    { name: 'Quản lý cấp cao', wage: 3_000 },
    { name: 'Bậc thầy', wage: 3_750 },
];

const SPREAD = 0.2;
for (const l of LEVELS) {
    l.min = Math.round(l.wage * (1 - SPREAD));
    l.max = Math.round(l.wage * (1 + SPREAD));
}

// Kho việc ngẫu nhiên. `title` là tên ngắn, `did` nối sau "Bạn đã ..."
const TASKS = [
    { emoji: '🧹', title: 'Quét sân chợ', did: 'quét sạch sân chợ' },
    { emoji: '🍳', title: 'Rửa bát', did: 'rửa xong chồng bát đĩa cao như núi' },
    { emoji: '📦', title: 'Bốc vác', did: 'khiêng hàng xuống từ xe tải' },
    { emoji: '🧱', title: 'Xây tường', did: 'trộn vữa và xây xong một bức tường' },
    { emoji: '🔧', title: 'Sửa xe', did: 'sửa xong chiếc xe tải cũ' },
    { emoji: '🚚', title: 'Giao hàng', did: 'giao xong một chuyến hàng đường dài' },
    { emoji: '🌾', title: 'Gặt lúa', did: 'gặt xong một thửa ruộng' },
    { emoji: '🐄', title: 'Chăn bò', did: 'dắt đàn bò ra đồng cỏ' },
    { emoji: '🎣', title: 'Vá lưới', did: 'vá xong tấm lưới rách' },
    { emoji: '🪵', title: 'Chẻ củi', did: 'chẻ một chồng củi cho mùa đông' },
    { emoji: '🛒', title: 'Bán hàng', did: 'đứng quầy bán hàng cả buổi' },
    { emoji: '☕', title: 'Pha cà phê', did: 'pha hàng chục ly cà phê cho khách' },
    { emoji: '📮', title: 'Phát thư', did: 'đưa thư tới từng nhà trong xóm' },
    { emoji: '🧵', title: 'May áo', did: 'may xong một lô áo đặt hàng' },
    { emoji: '🍞', title: 'Nướng bánh', did: 'nướng xong mẻ bánh mì buổi sáng' },
    { emoji: '🔨', title: 'Đóng bàn ghế', did: 'đóng xong bộ bàn ghế mới' },
    { emoji: '🎨', title: 'Sơn tường', did: 'sơn lại bức tường loang lổ' },
    { emoji: '🚜', title: 'Cày ruộng', did: 'cày xong mảnh ruộng ven sông' },
    { emoji: '⛏️', title: 'Đào mương', did: 'đào xong con mương tưới nước' },
    { emoji: '🪴', title: 'Làm vườn', did: 'tỉa cây và nhổ cỏ cả khu vườn' },
    { emoji: '🧺', title: 'Giặt là', did: 'giặt và là xong cả chồng quần áo' },
    { emoji: '🚌', title: 'Lái xe buýt', did: 'lái xe buýt hết một vòng thành phố' },
    { emoji: '📚', title: 'Dạy kèm', did: 'dạy kèm một buổi cho học sinh' },
    { emoji: '🛠️', title: 'Lắp ráp máy', did: 'lắp ráp xong một chiếc máy' },
    { emoji: '🐟', title: 'Phân loại cá', did: 'phân loại cá ở bến cảng' },
    { emoji: '🧯', title: 'Kiểm tra an toàn', did: 'kiểm tra an toàn cả xưởng' },
    { emoji: '🧾', title: 'Đối chiếu sổ sách', did: 'đối chiếu xong sổ sách cuối ngày' },
    { emoji: '💡', title: 'Sửa điện', did: 'sửa xong đường dây điện bị chập' },
    { emoji: '🧽', title: 'Lau kính', did: 'lau sạch cả dãy cửa kính' },
    { emoji: '🪣', title: 'Xách nước', did: 'xách đầy bể nước cho cả xóm' },
];

// Tổng số ca cần để đi từ cấp 1 tới cấp cao nhất
const TOTAL_TO_TOP = WORKS_PER_LEVEL * (LEVELS.length - 1);

module.exports = { COOLDOWN_MS, WORKS_PER_LEVEL, LEVELS, TASKS, TOTAL_TO_TOP };