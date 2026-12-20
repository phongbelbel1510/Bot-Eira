// Dữ liệu DỰ ÁN DO BOT CHẠY (equy). Mỗi dự án có giá cổ phần dao động theo một bộ máy mô phỏng kết quả hoạt động.
//
// QUAN TRỌNG: lãi / lỗ của các dự án này KHÔNG phụ thuộc vào cửa hàng (eshopcan, emua, eshopvuon), KHÔNG lấy từ doanh thu bán hàng
// của ai, và KHÔNG lấy từ tiền người chơi thua cờ bạc. Giá chỉ chạy theo bộ máy ngẫu nhiên trong utils/botfunds.js
// (mỗi giờ một bước: lãi kỳ vọng nhỏ + dao động ngẫu nhiên, thỉnh thoảng có "tin tức" làm giá nhảy).
//
// Lãi kỳ vọng thấp hơn dự án của người chơi: xưởng của người chơi chạy hết công suất lãi tối đa khoảng 1,4%/ngày (+20% sau 21 ngày),
// còn dự án bot chỉ kỳ vọng 0,2 đến 0,45%/ngày. Mua bán còn mất phí 1,5% mỗi chiều nên cần giữ nhiều ngày mới hòa vốn, và giá có thể giảm.
//
// mu / sigma tính theo PHẦN TRĂM MỖI NGÀY (sigma là độ lệch chuẩn của biến động mỗi ngày). pJump là xác suất mỗi giờ có một tin tức làm giá nhảy.
const START_NAV = 1000;      // giá cổ phần lúc bắt đầu
const MIN_NAV = 100;         // sàn kỹ thuật, chỉ để tránh số về 0 (với các tham số này gần như không bao giờ chạm tới)
const BUY_FEE_PCT = 1.5;     // phí mua và phí bán, bị đốt
const SELL_FEE_PCT = 1.5;
const MAX_PER_USER = 2_000_000;      // giá trị cổ phần tối đa mỗi người được nắm ở mỗi dự án
const CAPACITY = 20_000_000;         // tổng giá trị cổ phần tối đa mỗi dự án nhận từ người chơi (giới hạn lượng tiền bot có thể phải trả lãi)
const HISTORY_DAYS = 5;              // lịch sử giá giữ 5 ngày cho biểu đồ
const BACKFILL_HOURS = HISTORY_DAYS * 24;   // lần đầu chạy, mô phỏng sẵn 5 ngày để biểu đồ không trống

const FUNDS = [
    { key: 'binhminh', name: 'Nông trại Bình Minh', emoji: '🌾', risk: 'thấp', alias: ['b1'],
      mu: 0.20, sigma: 1.0, pJump: 0.003,
      desc: 'Trang trại lúa và rau do bot quản lý, kết quả ổn định.',
      good: ['Thời tiết thuận lợi, vụ mùa bội thu', 'Bình Minh ký được hợp đồng thu mua dài hạn', 'Giá nông sản trong khu vực tăng'],
      bad: ['Sâu bệnh làm hỏng một phần vụ mùa', 'Mưa lớn kéo dài làm chậm thu hoạch', 'Giá phân bón tăng mạnh'] },
    { key: 'haiau', name: 'Đội tàu Hải Âu', emoji: '🐟', risk: 'vừa', alias: ['b2'],
      mu: 0.30, sigma: 2.0, pJump: 0.004,
      desc: 'Đội tàu đánh bắt xa bờ do bot điều hành, phụ thuộc vào biển và thời tiết.',
      good: ['Đội tàu gặp luồng cá lớn, đầy khoang', 'Hải Âu mở thêm tuyến bán hàng mới', 'Biển lặng, cả đội ra khơi trọn tuần'],
      bad: ['Bão làm cả đội phải vào bờ trú ẩn', 'Một tàu gặp sự cố máy, tốn tiền sửa chữa', 'Luồng cá di chuyển, sản lượng sụt giảm'] },
    { key: 'daiphat', name: 'Xưởng gỗ Đại Phát', emoji: '🪵', risk: 'cao', alias: ['b3'],
      mu: 0.40, sigma: 3.5, pJump: 0.005,
      desc: 'Xưởng gỗ nhận đơn xây dựng lớn do bot vận hành, doanh thu theo từng hợp đồng.',
      good: ['Đại Phát trúng thầu một công trình lớn', 'Đơn hàng xuất khẩu đồ gỗ tăng đột biến', 'Giá gỗ thành phẩm tăng'],
      bad: ['Khách lớn hoãn thanh toán một hợp đồng', 'Lô gỗ nhập về bị ẩm mốc, phải loại bỏ', 'Đơn hàng xây dựng chững lại'] },
    { key: 'kimcuong', name: 'Mỏ kim cương Thạch Anh', emoji: '💎', risk: 'rất cao', alias: ['b4'],
      mu: 0.45, sigma: 6.0, pJump: 0.006,
      desc: 'Dự án khai thác mỏ do bot điều hành, có thể lãi lớn hoặc lỗ nặng.',
      good: ['Phát hiện mạch quặng mới giàu trữ lượng', 'Giá đá quý trên thị trường tăng vọt', 'Mỏ vượt kế hoạch khai thác tháng'],
      bad: ['Sạt lở làm đình trệ khai thác', 'Mạch quặng cạn sớm hơn dự báo', 'Giá đá quý giảm mạnh'] },
];

// Mã gọi nhanh: b1 đến b4 (số thuần túy dành cho dự án của người chơi). Tên người chơi đặt cho dự án không được trùng các mã / tên này (xem startup.create).
const byKey = new Map(FUNDS.map((f) => [f.key, f]));
function findFund(text, norm) {
    const k = norm(String(text ?? ''));
    if (!k) return null;
    return FUNDS.find((f) => f.key === k || f.alias.includes(k) || norm(f.name) === k) || null;
}

module.exports = { START_NAV, MIN_NAV, BUY_FEE_PCT, SELL_FEE_PCT, MAX_PER_USER, CAPACITY, HISTORY_DAYS, BACKFILL_HOURS, FUNDS, byKey, findFund };