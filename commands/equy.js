// commands/equy.js: LỐI TẮT. Dự án do bot chạy giờ nằm trong `ecp` (mục "Dự án do bot chạy").
// `equy` chỉ là cách gõ nhanh: mở thẳng `ecp` ở mục đó. `equy mua b2 5`, `equy ban b2`, `equy haiau` chạy y như với `ecp`.
module.exports = {
    name: 'quy',
    aliases: ['duanbot'],
    description: 'Lối tắt của ecp: mở thẳng mục dự án do bot chạy',
    async run(msg, args) {
        return require('./ecophieu').run(msg, args, { tab: 'bots' });
    },
};