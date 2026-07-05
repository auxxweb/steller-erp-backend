import Rental from '../models/Rental.js';
import { INVOICE_STATUS } from '../models/constants/enums.js';

const NON_BILLABLE_INVOICE_STATUSES = [INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED];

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
  if (stored !== undefined && stored !== null && stored !== lineSubtotal) {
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
