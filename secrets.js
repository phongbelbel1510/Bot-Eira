// secrets.js: nạp bí mật (token Discord, khóa Google Drive...) từ Doppler vào process.env trước khi bot khởi động.
// Cách dùng: trên host chỉ đặt MỘT biến môi trường là DOPPLER_TOKEN (service token dạng dp.st.prd.xxxx, chỉ đọc, gắn với một config),
// mọi bí mật khác để trên Doppler. index.js gọi `await loadSecrets()` ngay đầu hàm main.
//
// - Không có DOPPLER_TOKEN: bỏ qua, bot chạy như cũ bằng biến môi trường / config.json (tiện chạy trên máy bạn).
// - Giá trị trên Doppler ĐÈ lên biến môi trường cùng tên, nên Doppler là nguồn duy nhất (trừ DOPPLER_TOKEN thì không bao giờ bị đè).
// - Lỗi mạng / Doppler quá tải được thử lại 3 lần. Sai token (401/403) thì dừng thử ngay.
// - Đặt DOPPLER_REQUIRED=1 để bot DỪNG khi không lấy được bí mật (thay vì chạy tiếp bằng biến cũ).
// - Không bao giờ ghi giá trị bí mật (hoặc token) ra log, chỉ ghi số lượng.
// Dùng fetch có sẵn của Node 18 trở lên, không cần cài thêm gói nào.
const DEFAULTS = {
    apiUrl: 'https://api.doppler.com',   // đổi bằng biến DOPPLER_API_URL (chỉ cần khi qua proxy / kiểm thử)
    timeoutMs: 10_000,                   // chờ tối đa mỗi lần gọi
    attempts: 3,                         // số lần thử khi lỗi mạng / 5xx / 429
    retryDelayMs: 1000,                  // nghỉ giữa các lần thử (nhân đôi mỗi lần)
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lỗi gắn thêm: status (mã HTTP) và retry (có nên thử lại không)
function httpError(status) {
    const hint = status === 401 ? 'service token sai hoặc đã bị thu hồi'
        : status === 403 ? 'token không có quyền đọc config này'
        : status === 404 ? 'không tìm thấy project / config'
        : status === 429 ? 'gọi quá nhiều, Doppler giới hạn tốc độ'
        : 'lỗi phía Doppler';
    const e = new Error(`Doppler trả về HTTP ${status} (${hint})`);
    e.status = status;
    e.retry = status === 429 || status >= 500;
    return e;
}

async function fetchOnce(url, token, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: ctrl.signal });
        if (!res.ok) throw httpError(res.status);
        const data = await res.json();
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error('Doppler trả về dữ liệu không đúng dạng'), { retry: false });
        return data;
    } catch (err) {
        if (err.status !== undefined || err.retry === false) throw err;                       // lỗi đã phân loại
        if (err.name === 'AbortError') throw Object.assign(new Error(`Quá thời gian chờ Doppler (${timeoutMs} ms)`), { retry: true });
        throw Object.assign(new Error(`Không kết nối được Doppler (${err.cause?.code || err.message})`), { retry: true });
    } finally {
        clearTimeout(timer);
    }
}

// Trả về { ok, count, project, config, environment } hoặc { ok: false, error }. Chỉ ném lỗi khi DOPPLER_REQUIRED bật.
async function loadSecrets(options = {}) {
    const token = String(process.env.DOPPLER_TOKEN || '').trim();   // bỏ khoảng trắng / xuống dòng dán thừa
    if (!token) {
        console.log('[secrets] Không có DOPPLER_TOKEN, dùng biến môi trường / config.json như cũ.');
        return { ok: true, count: 0, skipped: true };
    }

    const cfg = { ...DEFAULTS, ...(process.env.DOPPLER_API_URL ? { apiUrl: process.env.DOPPLER_API_URL } : {}), ...options };
    const url = `${cfg.apiUrl.replace(/\/+$/, '')}/v3/configs/config/secrets/download?format=json`;
    const required = /^(1|true|yes)$/i.test(String(process.env.DOPPLER_REQUIRED || ''));

    let data = null, lastErr = null;
    for (let attempt = 1; attempt <= cfg.attempts; attempt++) {
        try {
            data = await fetchOnce(url, token, cfg.timeoutMs);
            break;
        } catch (err) {
            lastErr = err;
            if (!err.retry || attempt === cfg.attempts) break;
            console.warn(`[secrets] Lần ${attempt}/${cfg.attempts} thất bại: ${err.message}. Thử lại...`);
            await sleep(cfg.retryDelayMs * 2 ** (attempt - 1));
        }
    }

    if (!data) {
        const msg = `Không lấy được bí mật từ Doppler: ${lastErr.message}`;
        if (required) throw new Error(`[secrets] ${msg} (DOPPLER_REQUIRED đang bật nên bot dừng lại)`);
        console.error(`[secrets] ${msg}. Tiếp tục bằng biến môi trường / config.json hiện có.`);
        return { ok: false, error: lastErr.message };
    }

    let count = 0;
    for (const [name, value] of Object.entries(data)) {
        if (name === 'DOPPLER_TOKEN' || typeof value !== 'string') continue;   // không bao giờ đè token gốc, bỏ qua giá trị rỗng/null
        process.env[name] = value;
        count++;
    }
    const where = [data.DOPPLER_PROJECT, data.DOPPLER_CONFIG].filter(Boolean).join(' / ');
    console.log(`[secrets] Đã nạp ${count} biến từ Doppler${where ? ` (${where})` : ''}.`);
    return { ok: true, count, project: data.DOPPLER_PROJECT, config: data.DOPPLER_CONFIG, environment: data.DOPPLER_ENVIRONMENT };
}

module.exports = { loadSecrets };