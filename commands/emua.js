
const { getUser, buyMaterial } = require('../utils/db');
const { findFamily, TIER1_PRICE } = require('../data/materials');
const { MAT } = require('../emojis');
const { eira, num } = require('../utils/format');

module.exports = {
    name: 'mua',
    description: 'Mua nguyên liệu cần câu',

    async run(msg, args) {
        const id = msg.author.id;

        const fam = findFamily(args[0]);
        if (!fam) {
            return msg.reply(
                'Không có loại này. Dùng số 1-4 hoặc tên: `day`, `luoi`, `than`, `phukien`.\n' +
                'Ví dụ: `emua 1 500`'
            );
        }

        const u = getUser(id);

        let qty;
        const q = (args[1] || '1').toLowerCase();

        if (q === 'max') {
            qty = Math.floor(u.eira / TIER1_PRICE);
        } else if (/^\d+$/.test(q)) {
            qty = Number(q);
        } else {
            return msg.reply(
                'Số lượng không hợp lệ. VD: `emua 1 500` hoặc `emua 1 max`.'
            );
        }

        if (qty <= 0) {
            return msg.reply(
                `Bạn chưa đủ Eira để mua (mỗi món ${eira(TIER1_PRICE)}).`
            );
        }

        const r = buyMaterial(id, fam.key, qty);

        if (!r.ok) {
            if (r.reason === 'money') {
                return msg.reply(`Cần ${eira(r.cost)} để mua, bạn chưa đủ.`);
            }

            return msg.reply('Không mua được, thử lại nhé.');
        }

        return msg.reply(
            `🛒 Đã mua **${num(qty)}** ${MAT[fam.key][0]} ${require('../data/materials').matName(fam.key, 1)}, trả ${eira(r.cost)}.\n` +
            'Dùng `eghep` để ghép lên bậc cao.'
        );
    },
};
