// utils/bet.js: đọc số tiền cược người chơi gõ: 5000, 5.000, 5,000, 5k, 1.5m, 2tr, 1b, half (một nửa số dư), all (tất cả).
// Trả về { bet, special }: special = true khi là half / all (để biết có thể bị cắt xuống mức cược tối đa).
function parseBet(text, balance) {
    const t = String(text || '').toLowerCase().replace(/\s+/g, '');
    if (t === 'all' || t === 'tatca') return { bet: balance, special: true };
    if (t === 'half' || t === 'nua' || t === '1/2') return { bet: Math.floor(balance / 2), special: true };
    const m = t.match(/^(\d+(?:[.,]\d+)?)(k|m|tr|b|ty)$/);
    if (m) return { bet: Math.round(parseFloat(m[1].replace(',', '.')) * { k: 1e3, m: 1e6, tr: 1e6, b: 1e9, ty: 1e9 }[m[2]]) };
    if (/^\d{1,3}(\.\d{3})+$/.test(t)) return { bet: Number(t.replace(/\./g, '')) };
    if (/^\d{1,3}(,\d{3})+$/.test(t)) return { bet: Number(t.replace(/,/g, '')) };
    if (/^\d+$/.test(t)) return { bet: Number(t) };
    return { bet: NaN };
}

module.exports = { parseBet };