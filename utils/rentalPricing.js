/**
 * Compute rental duration in whole days (minimum 1).
 */
export const computeDurationDays = (startAt, endAt) => {
  const start = new Date(startAt);
  const end = new Date(endAt);
  const ms = end.getTime() - start.getTime();
  // Small tolerance so seconds/minutes of clock drift past a day boundary
  // (e.g. browser vs server time) do not bill a whole extra day.
  const toleranceMs = 15 * 60 * 1000;
  const days = Math.ceil((ms - toleranceMs) / (1000 * 60 * 60 * 24));
  return Math.max(1, days);
};

/**
 * Pick unit rate from product/combo pricing by rate type.
 */
export const resolveUnitRate = (pricing = {}, rateType = 'daily') => {
  if (!pricing) return 0;
  // Backward compat: older products stored rates at root
  const p =
    pricing.individual || pricing.combo
      ? pricing.individual || pricing.combo
      : pricing;
  switch (rateType) {
    case 'weekly':
      return p.weeklyRate ?? (p.dailyRate ? p.dailyRate * 7 : 0);
    case 'monthly':
      return p.monthlyRate ?? (p.dailyRate ? p.dailyRate * 30 : 0);
    case 'flat':
      return p.dailyRate ?? 0;
    case 'daily':
    default:
      return p.dailyRate ?? 0;
  }
};

/**
 * Line totals for one rental item.
 */
export const computeLineAmounts = ({
  unitRate,
  quantity = 1,
  durationDays = 1,
  rateType = 'daily',
  lineDiscount = 0,
  taxRate = 0,
}) => {
  const qty = Math.max(1, quantity);
  const days = Math.max(1, durationDays);
  let lineSubtotal = unitRate * qty;

  if (rateType === 'daily') {
    lineSubtotal = unitRate * qty * days;
  } else if (rateType === 'weekly') {
    lineSubtotal = unitRate * qty * Math.ceil(days / 7);
  } else if (rateType === 'monthly') {
    lineSubtotal = unitRate * qty * Math.ceil(days / 30);
  }

  const discount = Math.min(lineSubtotal, Math.max(0, lineDiscount));
  const afterDiscount = lineSubtotal - discount;
  const lineTax = Math.round((afterDiscount * taxRate) / 100);
  const lineTotal = afterDiscount + lineTax;

  return {
    lineSubtotal,
    lineDiscount: discount,
    lineTax,
    lineTotal,
  };
};

/** Per-day equivalent of a line's rate (weekly/monthly rates spread over their period). */
export const dailyEquivalentRate = (item) => {
  const rate = Math.max(0, Number(item?.unitRate) || 0);
  const qty = Math.max(1, Number(item?.quantity) || 1);
  switch (item?.rateType) {
    case 'weekly':
      return (rate / 7) * qty;
    case 'monthly':
      return (rate / 30) * qty;
    default:
      return rate * qty;
  }
};

/**
 * Late fee for items returned after the scheduled end (+ grace hours).
 * Each started late day is charged at the item's normal per-day rate.
 */
export const computeLateFee = ({ items = [], scheduledEndAt, graceHours = 0, now = new Date() }) => {
  const dueMs = new Date(scheduledEndAt).getTime();
  if (Number.isNaN(dueMs)) return 0;
  const graceMs = Math.max(0, Number(graceHours) || 0) * 60 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;

  const fee = items.reduce((sum, item) => {
    if (item?.status === 'cancelled') return sum;
    const returnedMs = new Date(item?.returnedAt || now).getTime();
    const lateMs = returnedMs - dueMs;
    if (Number.isNaN(lateMs) || lateMs <= graceMs) return sum;
    // Grace applies to every day boundary: 24h + 1h late with a 2h grace = 1 late day.
    const daysLate = Math.max(1, Math.ceil((lateMs - graceMs) / dayMs));
    return sum + daysLate * dailyEquivalentRate(item);
  }, 0);

  return Math.round(fee);
};

/** Balance owed on the rental header after fees, advance and payments. */
export const computeRentalBalanceDue = (amounts = {}) =>
  Math.max(
    0,
    (Number(amounts.total) || 0) +
      (Number(amounts.lateFee) || 0) +
      (Number(amounts.damageFee) || 0) -
      (Number(amounts.deposit) || 0) -
      (Number(amounts.amountPaid) || 0),
  );

/**
 * Aggregate rental header amounts from line items.
 */
export const aggregateRentalAmounts = (lines, { taxRate = 0, deposit = 0 } = {}) => {
  const subtotal = lines.reduce((s, l) => s + (l.lineSubtotal || 0), 0);
  const discount = lines.reduce((s, l) => s + (l.lineDiscount || 0), 0);
  const tax = lines.reduce((s, l) => s + (l.lineTax || 0), 0);
  const total = lines.reduce((s, l) => s + (l.lineTotal || 0), 0);

  return {
    subtotal,
    discount,
    tax,
    total,
    deposit: deposit || 0,
    lateFee: 0,
    damageFee: 0,
    amountPaid: 0,
    balanceDue: Math.max(0, total - (deposit || 0)),
  };
};
