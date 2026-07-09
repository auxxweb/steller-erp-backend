import Rental from '../models/Rental.js';
import { INVOICE_STATUS } from '../models/constants/enums.js';
import { recalculateInvoiceAmounts } from './invoiceCalculations.js';
import {
  defaultInvoiceGstEnabled,
  defaultInvoiceGstRate,
  normalizeGstPolicy,
} from './gstPolicy.js';

const NON_BILLABLE_INVOICE_STATUSES = [INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED];

/** Pre-tax bill line amount from a rental item. */
export const rentalItemBillAmount = (item) => {
  const lineSubtotal = Number(item?.lineSubtotal) || 0;
  if (lineSubtotal > 0) return lineSubtotal;

  const lineTotal = Number(item?.lineTotal) || 0;
  const lineTax = Number(item?.lineTax) || 0;
  if (lineTotal > 0) return Math.max(0, lineTotal - lineTax);

  const unitRate = Number(item?.unitRate) || 0;
  const qty = Math.max(1, Number(item?.quantity) || 1);
  return unitRate * qty;
};

export const buildInvoiceLineItemsFromRental = (items, taxRate) =>
  (items || []).map((item) => {
    const productName = item.product?.name || 'Rental item';
    const serialLabel =
      item.productUnit && typeof item.productUnit === 'object'
        ? [item.productUnit.serialNumber, item.productUnit.uniqueCode].filter(Boolean).join(' · ')
        : null;
    const billAmount = rentalItemBillAmount(item);

    return {
      description: serialLabel ? `${productName} (${serialLabel})` : productName,
      product: item.product?._id || item.product,
      rentalItem: item._id,
      quantity: item.quantity ?? 1,
      unitPrice: item.unitRate ?? 0,
      taxRate,
      lineTotal: billAmount,
    };
  });

export const sumInvoiceLineAmounts = (lineItems = []) =>
  lineItems.reduce((sum, line) => sum + (Number(line.lineTotal) || 0), 0);

export const resolveRentalBillSubtotal = (rental) => {
  const subtotal = Number(rental?.amounts?.subtotal) || 0;
  if (subtotal > 0) return subtotal;

  const total = Number(rental?.amounts?.total) || 0;
  const tax = Number(rental?.amounts?.tax) || 0;
  if (total > 0) return Math.max(0, total - tax);

  return 0;
};

/** Seed bill subtotal from rental when invoice line items have no value. */
export const seedInvoiceAmountOverrides = (rental, lineItems = []) => {
  if (sumInvoiceLineAmounts(lineItems) > 0) return {};
  const rentalSubtotal = resolveRentalBillSubtotal(rental);
  return rentalSubtotal > 0 ? { subtotal: rentalSubtotal } : {};
};

/**
 * Rebuild line items / subtotal from rental when invoice totals are missing.
 * Returns true when invoice fields were updated (caller should recalculate amounts).
 */
export const repairInvoiceFromRental = (invoice, rental, rentalItems = []) => {
  const currentTotal = Number(invoice.amounts?.total) || 0;
  const currentLineSum = sumInvoiceLineAmounts(invoice.lineItems);
  const needsRepair = currentTotal <= 0 && currentLineSum <= 0;
  if (!needsRepair || !rental) return false;

  const gstRate = rental.taxRate ?? invoice.amounts?.gstRate ?? 18;
  const builtLines = buildInvoiceLineItemsFromRental(rentalItems, gstRate);
  const builtSum = sumInvoiceLineAmounts(builtLines);

  if (builtLines.length > 0) {
    invoice.lineItems = builtLines;
  }

  const seed = seedInvoiceAmountOverrides(rental, invoice.lineItems);
  if (seed.subtotal) {
    invoice.amounts = { ...(invoice.amounts || {}), subtotal: seed.subtotal };
  } else if (builtSum <= 0) {
    return false;
  }

  return true;
};

/** Compute display amounts when stored invoice totals are zero but rental has values. */
export const resolveInvoiceAmountsForDisplay = (invoice, rental, rentalItems = [], orgGst) => {
  const stored = invoice.amounts || {};
  if (Number(stored.total) > 0) return stored;
  if (!rental) return stored;

  const policy = normalizeGstPolicy(orgGst);
  const gstRate = stored.gstRate ?? rental.taxRate ?? defaultInvoiceGstRate(policy);
  const lineItems =
    sumInvoiceLineAmounts(invoice.lineItems) > 0
      ? invoice.lineItems
      : buildInvoiceLineItemsFromRental(rentalItems, gstRate);
  const seed = seedInvoiceAmountOverrides(rental, lineItems);
  const gstEnabled =
    stored.gstEnabled !== undefined && stored.gstEnabled !== null
      ? Boolean(stored.gstEnabled)
      : defaultInvoiceGstEnabled(policy);

  return recalculateInvoiceAmounts({
    lineItems,
    subtotalOverride: seed.subtotal,
    discount: stored.discount,
    lateFee: stored.lateFee ?? rental.amounts?.lateFee,
    damageFee: stored.damageFee ?? rental.amounts?.damageFee,
    gstEnabled: policy.pricesIncludeGst ? false : gstEnabled,
    gstRate,
    advanceAmount: stored.advanceAmount ?? rental.amounts?.deposit,
    amountPaid: stored.amountPaid,
  });
};

/**
 * Preserve a manually edited bill amount (stored subtotal ≠ line-item sum)
 * even after payments are recorded or the invoice is finalized.
 */
export const resolveSubtotalOverride = (invoice, overrides = {}) => {
  const lineSubtotal = (invoice.lineItems || []).reduce(
    (sum, line) => sum + (Number(line.lineTotal) || 0),
    0,
  );

  if (overrides.subtotal !== undefined && overrides.subtotal !== null) {
    return overrides.subtotal;
  }

  const stored = invoice.amounts?.subtotal;
  if (
    stored !== undefined &&
    stored !== null &&
    Number(stored) > 0 &&
    stored !== lineSubtotal
  ) {
    return stored;
  }

  return undefined;
};

export const mapInvoiceAmountsToRental = (invAmounts) => {
  if (!invAmounts) return null;
  return {
    subtotal: invAmounts.subtotal ?? 0,
    tax: invAmounts.tax ?? 0,
    total: invAmounts.total ?? 0,
    deposit: invAmounts.advanceAmount ?? 0,
    lateFee: invAmounts.lateFee ?? 0,
    damageFee: invAmounts.damageFee ?? 0,
    amountPaid: invAmounts.amountPaid ?? 0,
    balanceDue: invAmounts.balanceDue ?? 0,
  };
};

/** Prefer linked invoice amounts when present (for API responses). */
export const mergeInvoiceIntoRentalAmounts = (rental) => {
  const base = rental.amounts?.toObject?.() || rental.amounts || {};
  const inv = rental.invoice;
  if (
    !inv ||
    typeof inv !== 'object' ||
    !inv.amounts ||
    NON_BILLABLE_INVOICE_STATUSES.includes(inv.status)
  ) {
    return base;
  }
  return { ...base, ...mapInvoiceAmountsToRental(inv.amounts) };
};

export const syncRentalAmountsFromInvoice = async (rentalRef, invoice) => {
  const rentalId = rentalRef?._id?.toString?.() || rentalRef?.toString?.();
  if (!rentalId || !invoice?.amounts) return;
  const mapped = mapInvoiceAmountsToRental(invoice.amounts);
  await Rental.findByIdAndUpdate(rentalId, { $set: { amounts: mapped } });
};
