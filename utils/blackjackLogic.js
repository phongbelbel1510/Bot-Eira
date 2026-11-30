// utils/blackjackLogic.js: luật blackjack, thuần tính toán (không đụng database, không đụng Discord).
// Luật (kiểu casino Mỹ): 6 bộ bài xáo mới mỗi ván, nhà cái dằn ở mọi mức 17 (kể cả 17 mềm).
//   Blackjack (A + 10/J/Q/K ở 2 lá đầu) trả 3:2. Nhà cái kiểm tra blackjack ngay từ đầu (không có bảo hiểm).
//   Gấp đôi: được ở 2 lá đầu của một tay (kể cả sau khi chia), rút đúng 1 lá rồi dằn.
//   Chia bài: 2 lá đầu cùng điểm (10/J/Q/K coi là cùng điểm), chia 1 lần. Chia hai con Át: mỗi tay nhận 1 lá rồi dằn.
//   Tay sau khi chia mà được 21 chỉ tính 21 thường (không phải blackjack, trả 1:1).
// Mọi hàm hành động sửa trực tiếp state. Tiền cược do nơi gọi lo (trừ tiền trước khi gọi doubleDown / split).
const crypto = require('node:crypto');

const DECKS = 6;
const BLACKJACK_PAYOUT = 1.5;          // thắng blackjack được thêm 1,5 lần cược
const DEALER_HITS_SOFT_17 = false;     // true: nhà cái rút ở 17 mềm (bất lợi cho người chơi hơn)

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

// Xáo bằng crypto.randomInt (Fisher-Yates) cho công bằng
function newShoe(decks = DECKS) {
    const shoe = [];
    for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) shoe.push({ r, s });
    for (let i = shoe.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
    }
    return shoe;
}

const points = (c) => (c.r === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.r) ? 10 : Number(c.r));

// { total, soft }: soft = đang tính một con Át là 11
function handValue(cards) {
    let total = 0, aces = 0;
    for (const c of cards) { total += points(c); if (c.r === 'A') aces++; }
    while (total > 21 && aces > 0) { total -= 10; aces--; }
    return { total, soft: aces > 0 };
}

const isNatural = (hand) => hand.cards.length === 2 && !hand.fromSplit && handValue(hand.cards).total === 21;
const cardText = (c) => `${c.r}${c.s}`;

const cur = (state) => state.hands[state.active];
const draw = (state) => state.shoe.pop();

// Bắt đầu ván. Chia: người chơi, nhà cái, người chơi, nhà cái (lá thứ 2 của nhà cái úp).
function start(bet, shoe = newShoe()) {
    const state = { shoe, dealer: [], hands: [{ cards: [], bet, done: false, fromSplit: false, doubled: false }], active: 0, over: false, results: null };
    const h = state.hands[0];
    h.cards.push(draw(state)); state.dealer.push(draw(state));
    h.cards.push(draw(state)); state.dealer.push(draw(state));
    const dealerNatural = handValue(state.dealer).total === 21;
    if (isNatural(h) || dealerNatural) { h.done = true; finish(state); }   // nhà cái "nhìn trộm" lá úp
    return state;
}

// Hành động nào đang được phép. balance = số Eira đang có (để biết có đủ tiền gấp đôi / chia không)
function legal(state, balance = Infinity) {
    if (state.over) return { hit: false, stand: false, double: false, split: false };
    const h = cur(state);
    const two = h.cards.length === 2;
    return {
        hit: true,
        stand: true,
        double: two && balance >= h.bet,
        split: two && state.hands.length === 1 && points(h.cards[0]) === points(h.cards[1]) && balance >= h.bet,
    };
}

function next(state) {
    const i = state.hands.findIndex((h) => !h.done);
    if (i === -1) finish(state); else state.active = i;
}

function hit(state) {
    const h = cur(state);
    h.cards.push(draw(state));
    if (handValue(h.cards).total >= 21) h.done = true;   // quắc hoặc đủ 21 thì tự dằn
    next(state);
}

function stand(state) { cur(state).done = true; next(state); }

// Nơi gọi phải trừ thêm đúng bằng cược hiện tại của tay này TRƯỚC khi gọi hàm
function doubleDown(state) {
    const h = cur(state);
    h.bet *= 2;
    h.doubled = true;
    h.cards.push(draw(state));
    h.done = true;
    next(state);
}

// Nơi gọi phải trừ thêm một lần cược TRƯỚC khi gọi hàm
function split(state) {
    const h = cur(state);
    const [a, b] = h.cards;
    const aces = a.r === 'A';
    state.hands = [a, b].map((c) => ({ cards: [c, draw(state)], bet: h.bet, done: false, fromSplit: true, doubled: false }));
    for (const x of state.hands) if (aces || handValue(x.cards).total === 21) x.done = true;
    state.active = 0;
    next(state);
}

// Nhà cái rút đến khi đủ, rồi tính kết quả
function finish(state) {
    const live = state.hands.some((h) => handValue(h.cards).total <= 21);
    const naturalPlayer = state.hands.some(isNatural);
    if (live && !naturalPlayer) {
        for (;;) {
            const v = handValue(state.dealer);
            if (v.total < 17 || (DEALER_HITS_SOFT_17 && v.total === 17 && v.soft)) state.dealer.push(draw(state));
            else break;
        }
    }
    state.over = true;
    state.results = settle(state);
}

// Mỗi tay: { outcome: 'blackjack'|'win'|'push'|'lose'|'bust', bet, returned }.  returned = tiền trả lại người chơi (đã gồm cược).
function settle(state) {
    const d = handValue(state.dealer).total;
    const dealerNatural = state.dealer.length === 2 && d === 21;
    const hands = state.hands.map((h) => {
        const v = handValue(h.cards).total;
        let outcome;
        if (v > 21) outcome = 'bust';
        else if (isNatural(h)) outcome = dealerNatural ? 'push' : 'blackjack';
        else if (dealerNatural) outcome = 'lose';
        else if (d > 21 || v > d) outcome = 'win';
        else if (v === d) outcome = 'push';
        else outcome = 'lose';
        const returned = outcome === 'blackjack' ? h.bet + Math.floor(h.bet * BLACKJACK_PAYOUT)
            : outcome === 'win' ? h.bet * 2
            : outcome === 'push' ? h.bet : 0;
        return { outcome, bet: h.bet, returned };
    });
    const staked = hands.reduce((s, h) => s + h.bet, 0);
    const returned = hands.reduce((s, h) => s + h.returned, 0);
    return { hands, staked, returned, net: returned - staked };
}

module.exports = {
    DECKS, BLACKJACK_PAYOUT, DEALER_HITS_SOFT_17,
    newShoe, handValue, isNatural, cardText, points, start, legal, hit, stand, doubleDown, split,
};