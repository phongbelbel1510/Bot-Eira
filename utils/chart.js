// utils/chart.js: vẽ ẢNH BIỂU ĐỒ cổ phiếu (PNG) từ dữ liệu của startup.chartData(). Chỉ vẽ, không đụng database.
//
// Bố cục: đường giá dạng bậc thang, mỗi đoạn ngang xanh khi giá tăng / đỏ khi giá giảm so với giao dịch trước (kèm mũi tên ▲ ▼ để
// không chỉ dựa vào màu), đường giá neo chấm xanh dương, khung giá hôm nay (trần / sàn), thanh khối lượng, sổ lệnh bên phải.
//
// Tiết kiệm RAM / CPU cho gói hosting nhỏ (gói free chỉ 256 MB RAM):
//   • DÙNG LẠI MỘT canvas duy nhất (tạo canvas mới mỗi lần làm RAM tăng ~100 MB trước khi bị dọn).
//   • Vẽ là đồng bộ nên không bao giờ có hai ảnh vẽ chồng lên nhau trên canvas dùng chung.
//   • Lưu ảnh đã vẽ CACHE_MS cho mỗi dự án (tối đa CACHE_MAX dự án).
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

const W = 900, H = 520;
const CACHE_MS = 60_000;
const CACHE_MAX = 20;
const TZ_OFFSET = 7 * 3600_000;   // giờ Việt Nam, để nhãn ngày trên trục ngang khớp với người chơi

const C = {
    bg: '#1e1f22', panel: '#2b2d31', grid: '#383a40', axis: '#4e5058',
    text: '#f2f3f5', sub: '#949ba4',
    up: '#23a559', down: '#f23f43', flat: '#949ba4', anchor: '#5b9bf0',
    band: 'rgba(255,255,255,0.06)',
};
const FONT = '"DejaVu Sans", "Segoe UI", Arial, sans-serif';

let fontsReady = false;
function ensureFonts() {
    if (fontsReady) return;
    fontsReady = true;
    if (GlobalFonts.families.some((f) => f.family === 'DejaVu Sans')) return;   // cardRenderer đã nạp rồi
    const dir = path.join(__dirname, '..', 'assets', 'fonts');
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
        if (/\.(ttf|otf)$/i.test(f)) { try { GlobalFonts.registerFromPath(path.join(dir, f)); } catch (e) { console.error('[chart] không nạp được phông', f, e.message); } }
    }
}

const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const pct = (x) => `${Math.abs(x * 100).toFixed(1).replace('.', ',')}%`;
const dirColor = (d) => (d > 0 ? C.up : d < 0 ? C.down : C.flat);

let shared = null;
const cache = new Map();   // id -> { at, buf }

function setFont(ctx, size, bold) { ctx.font = `${bold ? 'bold ' : ''}${size}px ${FONT}`; }
function text(ctx, str, x, y, { size = 14, color = C.text, bold = false, align = 'left' } = {}) {
    setFont(ctx, size, bold);
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(str, x, y);
}
function marker(ctx, x, y, dir, scale = 1) {
    ctx.fillStyle = dirColor(dir);
    ctx.strokeStyle = C.bg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const r = 6 * scale;
    if (dir > 0) { ctx.moveTo(x, y - r); ctx.lineTo(x - r, y + r * 0.8); ctx.lineTo(x + r, y + r * 0.8); ctx.closePath(); }
    else if (dir < 0) { ctx.moveTo(x, y + r); ctx.lineTo(x - r, y - r * 0.8); ctx.lineTo(x + r, y - r * 0.8); ctx.closePath(); }
    else ctx.arc(x, y, r * 0.75, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
}
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}

// Chọn bước chia trục giá "tròn" để có khoảng 4-5 vạch
function niceStep(range) {
    const raw = range / 4;
    const pow = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
    return 10 * pow;
}

function draw(ctx, d) {
    const s = d.s, now = d.now;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);

    // --- khung dữ liệu ---
    const trades = d.trades, snaps = d.snaps;
    const firstAt = Math.min(trades[0]?.at ?? Infinity, snaps[0]?.at ?? Infinity, s.started_at || Infinity);
    const t0 = Math.min(now - 6 * 3600_000, Math.max(d.since, Number.isFinite(firstAt) ? firstAt : now - 24 * 3600_000));
    const span = Math.max(1, now - t0);
    const x0 = 78, x1 = 566, yT = 100, yB = 330, vT = 352, vB = 410;
    const sx = (t) => x0 + ((x1 - x0) * (t - t0)) / span;

    // trục giá
    const vals = [];
    for (const t of trades) vals.push(t.price);
    for (const a of snaps) vals.push(a.anchor);
    if (d.band) vals.push(d.band.lo, d.band.hi);
    if (d.price > 0) vals.push(d.price);
    if (!vals.length) vals.push(1000);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const mid = (lo + hi) / 2;
    if (hi - lo < mid * 0.06) { lo = mid * 0.97; hi = mid * 1.03; }
    const pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    const step = niceStep(hi - lo);
    const pMin = Math.floor(lo / step) * step, pMax = Math.ceil(hi / step) * step;
    const sy = (p) => yB - ((yB - yT) * (p - pMin)) / (pMax - pMin);

    // --- tiêu đề ---
    const ref = s.ref_price || d.price;
    const chg = ref ? d.price / ref - 1 : 0;
    text(ctx, `#${s.id} ${s.name}`, 24, 36, { size: 22, bold: true });
    ctx.font = `bold 22px ${FONT}`;
    const nameW = ctx.measureText(`#${s.id} ${s.name}`).width;
    const px = Math.min(24 + nameW + 24, 470);
    text(ctx, fmt(d.price), px, 36, { size: 22, bold: true });
    if (d.live) {
        text(ctx, `${chg >= 0 ? '▲' : '▼'} ${pct(chg)} so với hôm qua`, px + 90, 36, { size: 15, color: chg > 0.0005 ? C.up : chg < -0.0005 ? C.down : C.sub });
    } else {
        text(ctx, s.status === 'bankrupt' ? 'Đã phá sản' : 'Đã kết thúc', px + 90, 36, { size: 15, color: C.sub });
    }

    // chú giải
    let lx = 24;
    const lg = (label, draw2, w) => { draw2(lx); text(ctx, label, lx + 34, 70, { size: 13, color: C.sub }); lx += 34 + w; };
    lg('Giá tăng', (x) => { ctx.strokeStyle = C.up; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x, 66); ctx.lineTo(x + 26, 66); ctx.stroke(); marker(ctx, x + 13, 66, 1, 0.8); }, 78);
    lg('Giá giảm', (x) => { ctx.strokeStyle = C.down; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(x, 66); ctx.lineTo(x + 26, 66); ctx.stroke(); marker(ctx, x + 13, 66, -1, 0.8); }, 82);
    lg('Giá neo', (x) => { ctx.strokeStyle = C.anchor; ctx.lineWidth = 2; ctx.setLineDash([2, 4]); ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x, 66); ctx.lineTo(x + 26, 66); ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'butt'; }, 64);
    if (d.band) lg('Khung giá hôm nay', (x) => { ctx.fillStyle = C.band; ctx.fillRect(x, 59, 26, 14); ctx.strokeStyle = C.sub; ctx.lineWidth = 1; ctx.setLineDash([5, 3]); ctx.strokeRect(x + 0.5, 59.5, 25, 13); ctx.setLineDash([]); }, 140);

    // --- lưới và nhãn trục ---
    ctx.lineWidth = 1;
    for (let p = pMin; p <= pMax + 1e-6; p += step) {
        ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x0, sy(p)); ctx.lineTo(x1, sy(p)); ctx.stroke();
        text(ctx, fmt(p), x0 - 10, sy(p) + 5, { size: 13, color: C.sub, align: 'right' });
    }

    // khung giá hôm nay (24 giờ cuối)
    if (d.band) {
        const bx = sx(Math.max(t0, now - 24 * 3600_000));
        ctx.fillStyle = C.band; ctx.fillRect(bx, sy(d.band.hi), x1 - bx, sy(d.band.lo) - sy(d.band.hi));
        ctx.strokeStyle = C.sub; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        for (const p of [d.band.hi, d.band.lo]) { ctx.beginPath(); ctx.moveTo(bx, sy(p)); ctx.lineTo(x1, sy(p)); ctx.stroke(); }
        ctx.setLineDash([]);
        text(ctx, `trần ${fmt(d.band.hi)}`, bx + 6, sy(d.band.hi) - 6, { size: 12, color: C.sub });
        text(ctx, `sàn ${fmt(d.band.lo)}`, bx + 6, sy(d.band.lo) + 16, { size: 12, color: C.sub });
    }

    // đường giá neo
    if (snaps.length > 1) {
        ctx.strokeStyle = C.anchor; ctx.lineWidth = 2; ctx.setLineDash([2, 4]); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath();
        snaps.forEach((a, i) => (i ? ctx.lineTo(sx(a.at), sy(a.anchor)) : ctx.moveTo(sx(a.at), sy(a.anchor))));
        ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'butt';
    }

    // đường giá giao dịch: các đoạn ngang đổi màu theo hướng giá
    const dirs = trades.map((t, i) => (i === 0 ? 0 : Math.sign(t.price - trades[i - 1].price)));
    if (!trades.length) {
        text(ctx, 'Chưa có giao dịch trong 5 ngày qua', (x0 + x1) / 2, (yT + yB) / 2, { size: 15, color: C.sub, align: 'center' });
    }
    trades.forEach((t, i) => {
        const xa = sx(t.at), xb = i + 1 < trades.length ? sx(trades[i + 1].at) : x1;
        ctx.strokeStyle = dirColor(dirs[i]); ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(xa, sy(t.price)); ctx.lineTo(xb, sy(t.price)); ctx.stroke();
        if (i + 1 < trades.length) {
            ctx.strokeStyle = dirColor(dirs[i + 1]); ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(xb, sy(t.price)); ctx.lineTo(xb, sy(trades[i + 1].price)); ctx.stroke();
        }
    });
    trades.forEach((t, i) => marker(ctx, sx(t.at), sy(t.price), dirs[i], i === trades.length - 1 ? 1.25 : 1));

    // nhãn giá hiện tại ở mép phải
    if (trades.length) {
        const col = chg > 0.0005 ? '#1f8f4d' : chg < -0.0005 ? '#d83a3d' : '#6d7178';
        const py = Math.max(yT - 6, Math.min(yB + 6, sy(trades[trades.length - 1].price)));
        roundRect(ctx, x1 + 4, py - 11, 58, 22, 5); ctx.fillStyle = col; ctx.fill();
        text(ctx, fmt(d.price), x1 + 33, py + 5, { size: 13, bold: true, color: '#fff', align: 'center' });
    }

    // --- khối lượng ---
    text(ctx, 'Khối lượng mỗi giao dịch (cổ phần)', x0, vT - 8, { size: 12, color: C.sub });
    ctx.strokeStyle = C.axis; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, vB); ctx.lineTo(x1, vB); ctx.stroke();
    const maxQ = Math.max(20, ...trades.map((t) => t.qty));
    trades.forEach((t, i) => {
        const h = Math.max(2, Math.round(((vB - vT - 4) * t.qty) / maxQ));
        ctx.globalAlpha = 0.6; ctx.fillStyle = dirColor(dirs[i]);
        ctx.fillRect(sx(t.at) - 3, vB - h, 6, h);
        ctx.globalAlpha = 1;
    });

    // --- trục thời gian: nhãn ngày tại 0 giờ (giờ Việt Nam) ---
    const firstMid = Math.ceil((t0 + TZ_OFFSET) / 86400_000) * 86400_000 - TZ_OFFSET;
    let lastX = -999;
    for (let t = firstMid; t <= now; t += 86400_000) {
        const x = sx(t);
        if (x < x0 + 4 || x - lastX < 46) continue;
        const dt = new Date(t + TZ_OFFSET);
        ctx.strokeStyle = C.grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, yB); ctx.lineTo(x, yB + 4); ctx.stroke();
        text(ctx, `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}`, x, vB + 24, { size: 12, color: C.sub, align: 'center' });
        lastX = x;
    }

    // --- chân trang ---
    const parts = [];
    if (d.band) parts.push(`Giá neo ${fmt(d.band.anchor)}`, `khung hôm nay ${fmt(d.band.lo)} đến ${fmt(d.band.hi)}`);
    parts.push(`${trades.length} giao dịch trong 5 ngày`);
    text(ctx, parts.join(' · '), 24, 482, { size: 13, color: C.sub });

    // --- sổ lệnh ---
    const bx = 646, bw = 234;
    roundRect(ctx, bx, 84, bw, 360, 10); ctx.fillStyle = C.panel; ctx.fill();
    text(ctx, 'Sổ lệnh', bx + 16, 112, { size: 16, bold: true });
    if (!d.live) {
        text(ctx, 'Dự án đã đóng,', bx + bw / 2, 250, { size: 14, color: C.sub, align: 'center' });
        text(ctx, 'không còn lệnh chờ.', bx + bw / 2, 272, { size: 14, color: C.sub, align: 'center' });
        return;
    }
    text(ctx, 'Giá', bx + 16, 138, { size: 12, color: C.sub });
    text(ctx, 'Cổ phần', bx + bw - 16, 138, { size: 12, color: C.sub, align: 'right' });
    text(ctx, 'Bán', bx + 16, 162, { size: 12, color: C.sub });
    const askRows = [...d.book.asks].reverse();   // giá cao ở trên, giá thấp nhất sát giữa
    for (let i = 0; i < 3; i++) {
        const r = askRows[i - (3 - askRows.length)];
        const y = 186 + i * 26;
        if (r && i >= 3 - askRows.length) { text(ctx, fmt(r.price), bx + 16, y, { size: 15, color: C.down }); text(ctx, fmt(r.shares), bx + bw - 16, y, { size: 15, align: 'right' }); }
        else text(ctx, '—', bx + 16, y, { size: 15, color: C.axis });
    }
    ctx.strokeStyle = C.axis; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(bx + 16, 268); ctx.lineTo(bx + bw - 16, 268); ctx.stroke();
    text(ctx, 'Gần nhất', bx + 16, 292, { size: 13, color: C.sub });
    text(ctx, fmt(d.price), bx + bw - 16, 293, { size: 17, bold: true, align: 'right' });
    ctx.beginPath(); ctx.moveTo(bx + 16, 304); ctx.lineTo(bx + bw - 16, 304); ctx.stroke();
    text(ctx, 'Mua', bx + 16, 328, { size: 12, color: C.sub });
    for (let i = 0; i < 3; i++) {
        const r = d.book.bids[i];
        const y = 352 + i * 26;
        if (r) { text(ctx, fmt(r.price), bx + 16, y, { size: 15, color: C.up }); text(ctx, fmt(r.shares), bx + bw - 16, y, { size: 15, align: 'right' }); }
        else text(ctx, '—', bx + 16, y, { size: 15, color: C.axis });
    }
    text(ctx, 'Lệnh mua đã ký quỹ tiền', bx + 16, 434, { size: 12, color: C.sub });
}


// ---------- chế độ DỰ ÁN DO BOT CHẠY (utils/botfunds.js): đường giá liền + tin tức, không có sổ lệnh ----------
function drawFund(ctx, d) {
    const f = d.fund, now = d.now, snaps = d.snaps;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);

    const x0 = 78, x1 = 800, yT = 112, yB = 392;
    const t0 = snaps.length ? snaps[0].at : now - 24 * 3600_000;
    const span = Math.max(1, now - t0);
    const sx = (t) => x0 + ((x1 - x0) * (Math.min(now, t) - t0)) / span;
    const navs = snaps.map((x) => x.nav);
    if (!navs.length) navs.push(d.price);
    let lo = Math.min(...navs), hi = Math.max(...navs);
    if (hi - lo < ((lo + hi) / 2) * 0.04) { const m = (lo + hi) / 2; lo = m * 0.98; hi = m * 1.02; }
    const pad = (hi - lo) * 0.1;
    const step = niceStep(hi - lo + 2 * pad);
    const pMin = Math.floor((lo - pad) / step) * step, pMax = Math.ceil((hi + pad) / step) * step;
    const sy = (p) => yB - ((yB - yT) * (p - pMin)) / (pMax - pMin);

    const first = snaps.length ? snaps[0].nav : d.price;
    const chg5 = first ? d.price / first - 1 : 0;
    const chg24 = d.ref ? d.price / d.ref - 1 : 0;
    const col = chg5 >= 0 ? C.up : C.down;

    // tiêu đề
    const title = `${f.emoji} ${f.name}`;
    text(ctx, title, 24, 36, { size: 22, bold: true });
    ctx.font = `bold 22px ${FONT}`;
    const px = Math.min(24 + ctx.measureText(title).width + 24, 520);
    text(ctx, fmt(d.price), px, 36, { size: 22, bold: true });
    text(ctx, `${chg24 >= 0 ? '▲' : '▼'} ${pct(chg24)} trong 24 giờ`, px + 90, 36, { size: 15, color: chg24 > 0.0005 ? C.up : chg24 < -0.0005 ? C.down : C.sub });
    text(ctx, `Dự án do bot chạy · rủi ro ${f.risk} · 5 ngày: ${chg5 >= 0 ? '▲' : '▼'} ${pct(chg5)}`, 24, 64, { size: 14, color: C.sub });

    // chú giải
    ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(24, 90); ctx.lineTo(50, 90); ctx.stroke();
    text(ctx, 'Giá cổ phần', 58, 95, { size: 13, color: C.sub });
    marker(ctx, 190, 90, 1, 0.9); text(ctx, 'Tin tốt', 202, 95, { size: 13, color: C.sub });
    marker(ctx, 290, 90, -1, 0.9); text(ctx, 'Tin xấu', 302, 95, { size: 13, color: C.sub });

    // lưới và nhãn trục giá
    ctx.lineWidth = 1;
    for (let p = pMin; p <= pMax + 1e-6; p += step) {
        ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(x0, sy(p)); ctx.lineTo(x1, sy(p)); ctx.stroke();
        text(ctx, fmt(p), x0 - 10, sy(p) + 5, { size: 13, color: C.sub, align: 'right' });
    }

    // vùng tô nhạt dưới đường giá và đường giá
    if (snaps.length > 1) {
        ctx.beginPath();
        snaps.forEach((a, i) => (i ? ctx.lineTo(sx(a.at), sy(a.nav)) : ctx.moveTo(sx(a.at), sy(a.nav))));
        ctx.lineTo(sx(snaps[snaps.length - 1].at), yB); ctx.lineTo(sx(snaps[0].at), yB); ctx.closePath();
        ctx.globalAlpha = 0.12; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.beginPath();
        snaps.forEach((a, i) => (i ? ctx.lineTo(sx(a.at), sy(a.nav)) : ctx.moveTo(sx(a.at), sy(a.nav))));
        ctx.stroke(); ctx.lineCap = 'butt';
    }
    // mũi tên tin tức
    const byAt = new Map(snaps.map((a) => [a.at, a.nav]));
    for (const e of d.events) {
        const v = byAt.get(e.at);
        if (v != null) marker(ctx, sx(e.at), sy(v), e.up ? 1 : -1, 1.15);
    }
    // nhãn giá hiện tại
    const py = Math.max(yT - 6, Math.min(yB + 6, sy(d.price)));
    roundRect(ctx, x1 + 4, py - 11, 58, 22, 5); ctx.fillStyle = chg24 >= 0 ? '#1f8f4d' : '#d83a3d'; ctx.fill();
    text(ctx, fmt(d.price), x1 + 33, py + 5, { size: 13, bold: true, color: '#fff', align: 'center' });

    // trục thời gian
    ctx.strokeStyle = C.axis; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, yB); ctx.lineTo(x1, yB); ctx.stroke();
    const firstMid = Math.ceil((t0 + TZ_OFFSET) / 86400_000) * 86400_000 - TZ_OFFSET;
    let lastX = -999;
    for (let t = firstMid; t <= now; t += 86400_000) {
        const x = sx(t);
        if (x < x0 + 4 || x - lastX < 46) continue;
        const dt = new Date(t + TZ_OFFSET);
        text(ctx, `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}`, x, yB + 24, { size: 12, color: C.sub, align: 'center' });
        lastX = x;
    }
    // chân trang
    text(ctx, `Cao nhất ${fmt(Math.max(...navs))} · thấp nhất ${fmt(Math.min(...navs))} · ${d.events.length} tin tức trong 5 ngày`, 24, 470, { size: 13, color: C.sub });
    text(ctx, 'Giá chỉ phản ánh kết quả hoạt động của dự án, có thể tăng hoặc giảm.', 24, 494, { size: 12, color: C.axis });
}

// Trả về Buffer PNG. fresh = true bỏ qua ảnh lưu sẵn (dùng sau khi người dùng vừa đặt lệnh hoặc bấm Làm mới).
function renderChart(d, { fresh = false } = {}) {
    ensureFonts();
    const id = d.fund ? `f:${d.fund.key}` : d.s.id;
    const hit = cache.get(id);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.buf;
    shared ||= createCanvas(W, H);
    (d.fund ? drawFund : draw)(shared.getContext('2d'), d);
    const buf = shared.toBuffer('image/png');
    cache.delete(id);
    cache.set(id, { at: Date.now(), buf });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return buf;
}

module.exports = { renderChart, W, H };