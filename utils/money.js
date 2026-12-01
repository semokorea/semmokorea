// utils/money.js — OEM 통화 규칙 (제안서·견적서·주문 공통)
// KRW(원화): 원 단위 정수, 부가세 10% / USD·CNY: 소수점 2자리, 부가세 없음
const CURRENCIES = ['KRW', 'USD', 'CNY'];
const normCurrency = c => (CURRENCIES.includes(String(c || '').toUpperCase()) ? String(c).toUpperCase() : 'KRW');
const roundC = (v, c) => (c === 'KRW' ? Math.round(v) : Math.round(v * 100) / 100);
const vatOf = (supply, c) => (c === 'KRW' ? Math.round(supply * 0.1) : 0);
// 금액 입력값 → 숫자 (쉼표 허용). 원화는 정수, 외화는 소수점 2자리로 맞춤. 잘못된 값은 NaN
function toMoney(v, c) {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? roundC(n, c) : NaN;
}
module.exports = { CURRENCIES, normCurrency, roundC, vatOf, toMoney };
