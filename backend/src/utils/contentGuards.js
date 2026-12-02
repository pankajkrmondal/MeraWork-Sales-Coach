/**
 * Checks applied to AI-written learner content before it is stored.
 * Decision (doc 13, section 5): teach public pricing only; no historical
 * discount amounts, coupons or promotions ever reach learners.
 */
export const DISCOUNT_PATTERN = /\bdiscount|\bcoupon|\bpromo(tion)?\b|\bpromo code|\bspecial offer|\d+\s?% off\b/i;

export function mentionsDiscount(text) {
  return DISCOUNT_PATTERN.test(text || '');
}
