import Product from '../models/Product.js';
import AppError from './AppError.js';
import { computeDurationDays, computeLineAmounts, resolveUnitRate } from './rentalPricing.js';

/**
 * Sum required advance from products that have advance payment enabled.
 * Uses each product's advance percentage against its line subtotal (before tax).
 */
export const computeRequiredAdvance = async ({
  lines = [],
  scheduledStartAt,
  scheduledEndAt,
  taxRate = 0,
}) => {
  if (!lines.length) {
    return { required: 0, hasRequired: false, products: [] };
  }

  const productIds = [...new Set(lines.map((l) => String(l.product)))];
  const productDocs = await Product.find({ _id: { $in: productIds } }).select(
    'name advancePayment pricing',
  );
  const productMap = new Map(productDocs.map((p) => [p._id.toString(), p]));

  const durationDays = computeDurationDays(scheduledStartAt, scheduledEndAt);
  let required = 0;
  const products = [];

  for (const line of lines) {
    const product = productMap.get(String(line.product));
    if (!product?.advancePayment?.required) continue;

    const pct = Math.max(0, Math.min(100, Number(product.advancePayment.percentage) || 0));
    if (pct <= 0) continue;

    const unitRate =
      line.unitRate ?? resolveUnitRate(product.pricing?.individual || product.pricing, line.rateType || 'daily');
    const { lineSubtotal } = computeLineAmounts({
      unitRate,
      quantity: line.quantity || 1,
      durationDays,
      rateType: line.rateType || 'daily',
      lineDiscount: line.lineDiscount || 0,
      taxRate: 0,
    });

    const lineAdvance = Math.round((lineSubtotal * pct) / 100);
    required += lineAdvance;
    products.push({
      id: product._id.toString(),
      name: product.name,
      percentage: pct,
      amount: lineAdvance,
    });
  }

  return {
    required,
    hasRequired: products.length > 0,
    products,
  };
};

export const assertAdvancePaymentForBooking = async ({
  payload,
  lines,
  skipAdvancePayment = false,
}) => {
  if (skipAdvancePayment) return { skipped: true, required: 0 };

  const { required, hasRequired, products } = await computeRequiredAdvance({
    lines,
    scheduledStartAt: payload.scheduledStartAt,
    scheduledEndAt: payload.scheduledEndAt,
    taxRate: payload.taxRate ?? 18,
  });

  if (!hasRequired) return { skipped: false, required: 0, products: [] };

  const advancePaid = Math.max(
    0,
    Number(payload.advancePaid ?? payload.deposit ?? payload.amountPaid) || 0,
  );

  if (advancePaid < required) {
    const names = products.map((p) => `${p.name} (${p.percentage}%)`).join(', ');
    throw new AppError(
      `Advance payment required for: ${names}. Collect at least ₹${required} or skip advance payment.`,
      400,
    );
  }

  return { skipped: false, required, products, advancePaid };
};
