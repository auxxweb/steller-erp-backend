export const DEFAULT_GST_PERCENTAGE = 18;

export const normalizeGstPolicy = (orgGst = {}) => ({
  gstNumber: String(orgGst.gstNumber ?? '').trim().toUpperCase(),
  gstPercentage: (() => {
    const n = Number(orgGst.gstPercentage ?? DEFAULT_GST_PERCENTAGE);
    return Number.isFinite(n) ? n : DEFAULT_GST_PERCENTAGE;
  })(),
  pricesIncludeGst: Boolean(orgGst.pricesIncludeGst),
});

/** Product/rental prices already include GST — do not add tax again on invoices. */
export const shouldApplyInvoiceGst = (orgGst) => !normalizeGstPolicy(orgGst).pricesIncludeGst;

/** GST is applied on the invoice, not on individual rental line items. */
export const rentalLineTaxRate = () => 0;

export const defaultInvoiceGstEnabled = (orgGst) => shouldApplyInvoiceGst(orgGst);

export const defaultInvoiceGstRate = (orgGst, fallback = DEFAULT_GST_PERCENTAGE) => {
  const policy = normalizeGstPolicy(orgGst);
  return policy.gstPercentage ?? fallback;
};

export const invoiceGstOverrides = (orgGst, existing = {}) => {
  const policy = normalizeGstPolicy(orgGst);
  if (policy.pricesIncludeGst) {
    return {
      ...existing,
      gstEnabled: false,
      gstRate: policy.gstPercentage,
    };
  }
  return {
    ...existing,
    gstEnabled:
      existing.gstEnabled !== undefined
        ? Boolean(existing.gstEnabled)
        : defaultInvoiceGstEnabled(policy),
    gstRate: existing.gstRate ?? policy.gstPercentage,
  };
};
