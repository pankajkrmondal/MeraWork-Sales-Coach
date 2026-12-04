/**
 * Checks applied to AI-written learner content before it is stored.
 * Decision (doc 13, section 5): teach public pricing only; no historical
 * discount amounts, coupons or promotions ever reach learners.
 */
export const DISCOUNT_PATTERN = /\bdiscount|\bcoupon|\bpromo(tion)?\b|\bpromo code|\bspecial offer|\d+\s?% off\b/i;

export function mentionsDiscount(text) {
  return DISCOUNT_PATTERN.test(text || '');
}

/**
 * A discount AMOUNT ("20% off", "a 15% discount", "₹50 off", "discount of $1").
 * This is what the pricing decision forbids; advice such as "never offer
 * discounts" mentions the word without an amount and is allowed.
 */
const DISCOUNT_AMOUNT_PATTERN =
  /\d+(\.\d+)?\s?%\s?(off|discount|cheaper|lower)|(discount|rebate|reduction)\s+of\s+(up to\s+)?(\$|₹|a\$|rs\.?\s?)?\s?\d|(\$|₹|a\$|rs\.?\s?)\s?\d[\d,.]*\s+(off|discount)|\d+(\.\d+)?\s?%\s+(promotional|promo|introductory)/i;

export function mentionsDiscountAmount(text) {
  return DISCOUNT_AMOUNT_PATTERN.test(text || '');
}
