import { resolveUnitRate } from './rentalPricing.js';
import AppError from './AppError.js';

/**
 * Duration multiplier for a rate type (per unit, before quantity).
 */
export const durationMultiplier = (durationDays, rateType) => {
  const days = Math.max(1, durationDays);
  switch (rateType) {
    case 'weekly':
      return Math.ceil(days / 7);
    case 'monthly':
      return Math.ceil(days / 30);
    case 'flat':
      return 1;
    case 'daily':
    default:
      return days;
  }
};

const RATE_FIELDS = ['dailyRate', 'weeklyRate', 'monthlyRate'];

export const itemHasPricing = (entry) => {
  const p = entry?.pricing || {};
  return RATE_FIELDS.some((key) => Number(p[key]) > 0);
};

/** Sum item rates × quantity into combo-level totals (for display / list views). */
export const aggregateComboPricingFromItems = (items = []) => {
  const totals = { dailyRate: 0, weeklyRate: 0, monthlyRate: 0 };
  for (const entry of items) {
    const qty = Math.max(1, entry.quantity || 1);
    const p = entry.pricing || {};
    RATE_FIELDS.forEach((key) => {
      const val = Number(p[key]);
      if (!Number.isNaN(val) && val > 0) totals[key] += val * qty;
    });
  }
  return totals;
};

const computeLegacyBundlePricing = ({
  combo,
  products,
  durationDays,
  rateType,
  taxRate,
}) => {
  const mult = durationMultiplier(durationDays, rateType);
  const bundleRate = resolveUnitRate(combo.pricing || {}, rateType);
  if (!bundleRate || bundleRate <= 0) {
    throw new AppError(`Combo has no ${rateType} rate configured`, 400);
  }

  const bundleSubtotal = bundleRate * mult;
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));
  const items = combo.items || [];
  const totalQty = items.reduce((s, e) => s + Math.max(1, e.quantity || 1), 0);

  const lineDetails = items.map((entry) => {
    const productId = entry.product?._id?.toString() || entry.product?.toString();
    const product = productMap.get(productId);
    const qty = Math.max(1, entry.quantity || 1);
    const share = totalQty > 0 ? qty / totalQty : 1 / Math.max(1, items.length);
    const lineSubtotal = Math.round(bundleSubtotal * share * 100) / 100;

    return {
      productId,
      productName: product?.name,
      sku: product?.sku,
      quantity: qty,
      unitRate: bundleRate,
      lineSubtotal,
    };
  });

  const linesSum = lineDetails.reduce((s, l) => s + l.lineSubtotal, 0);
  const diff = Math.round((bundleSubtotal - linesSum) * 100) / 100;
  if (lineDetails.length > 0 && diff !== 0) {
    lineDetails[lineDetails.length - 1].lineSubtotal += diff;
  }

  const tax = Math.round((bundleSubtotal * taxRate) / 100);
  const total = bundleSubtotal + tax;

  return {
    rateType,
    durationDays,
    durationMultiplier: mult,
    lines: lineDetails,
    bundleRate,
    bundleSubtotal,
    tax,
    total,
    perDay: mult > 0 ? Math.round((bundleSubtotal / mult) * 100) / 100 : bundleSubtotal,
  };
};

/**
 * Combo price from per-item rates (preferred) or legacy bundle rates on the combo.
 */
export const computeComboPricing = ({
  combo,
  products = [],
  durationDays = 1,
  rateType = 'daily',
  taxRate = 0,
}) => {
  const items = combo.items || [];
  const useItemPricing = items.some(itemHasPricing);

  if (!useItemPricing) {
    return computeLegacyBundlePricing({
      combo,
      products,
      durationDays,
      rateType,
      taxRate,
    });
  }

  const mult = durationMultiplier(durationDays, rateType);
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));

  let bundleSubtotal = 0;
  const lineDetails = items.map((entry) => {
    const productId = entry.product?._id?.toString() || entry.product?.toString();
    const product = productMap.get(productId);
    const qty = Math.max(1, entry.quantity || 1);
    const unitRate = resolveUnitRate(entry.pricing || {}, rateType);
    if (!unitRate || unitRate <= 0) {
      throw new AppError(
        `${product?.name || 'Product'} has no ${rateType} rate configured in this combo`,
        400,
      );
    }
    const lineSubtotal = Math.round(unitRate * qty * mult * 100) / 100;
    bundleSubtotal += lineSubtotal;

    return {
      productId,
      productName: product?.name,
      sku: product?.sku,
      quantity: qty,
      unitRate,
      lineSubtotal,
    };
  });

  bundleSubtotal = Math.round(bundleSubtotal * 100) / 100;
  const bundleRate = mult > 0 ? Math.round((bundleSubtotal / mult) * 100) / 100 : bundleSubtotal;
  const tax = Math.round((bundleSubtotal * taxRate) / 100);
  const total = bundleSubtotal + tax;

  return {
    rateType,
    durationDays,
    durationMultiplier: mult,
    lines: lineDetails,
    bundleRate,
    bundleSubtotal,
    tax,
    total,
    perDay: bundleRate,
  };
};

/**
 * Rental line payloads with computed unit rates (for booking engine).
 */
export const comboToRentalLines = (pricingResult, comboId) => {
  const mult = durationMultiplier(pricingResult.durationDays, pricingResult.rateType);
  return pricingResult.lines.map((line) => ({
    product: line.productId,
    quantity: line.quantity,
    combo: comboId,
    rateType: pricingResult.rateType,
    unitRate:
      line.quantity > 0 && mult > 0 ? line.lineSubtotal / (line.quantity * mult) : line.unitRate,
    lineDiscount: 0,
  }));
};

export default computeComboPricing;
