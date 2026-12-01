const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** Start of the current IST day or month, returned as a UTC Date. */
export function istPeriodStart(period, now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = period === 'month' ? 1 : ist.getUTCDate();
  return new Date(Date.UTC(y, m, d) - IST_OFFSET_MS);
}
