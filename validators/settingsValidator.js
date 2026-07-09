export const validateBranchSettings = (body) => {
  const errors = [];
  const { settings } = body;

  if (settings?.taxRate != null) {
    const n = Number(settings.taxRate);
    if (Number.isNaN(n) || n < 0 || n > 100) errors.push('Tax rate must be between 0 and 100');
  }
  if (settings?.defaultRentalGraceHours != null) {
    const n = Number(settings.defaultRentalGraceHours);
    if (Number.isNaN(n) || n < 0) errors.push('Grace hours cannot be negative');
  }
  if (settings?.invoicePrefix != null && !String(settings.invoicePrefix).trim()) {
    errors.push('Invoice prefix cannot be empty');
  }
  if (settings?.rentalPrefix != null && !String(settings.rentalPrefix).trim()) {
    errors.push('Rental prefix cannot be empty');
  }
  if (settings?.invoice?.gstin != null && settings.invoice.gstin !== '') {
    const gstin = String(settings.invoice.gstin).trim();
    if (gstin.length !== 15) errors.push('GSTIN must be 15 characters');
  }

  return errors;
};

export const validateOrganizationSettings = (body) => {
  const errors = [];

  if (body.risk?.prebookCancellationLimit != null) {
    const n = Number(body.risk.prebookCancellationLimit);
    if (!Number.isInteger(n) || n < 0) {
      errors.push('Pre-booking cancellation risk limit must be a whole number greater than or equal to 0');
    }
  }

  if (body.gst?.gstNumber != null) {
    const gstin = String(body.gst.gstNumber).trim().toUpperCase();
    if (gstin && gstin.length !== 15) {
      errors.push('GST number must be 15 characters when provided');
    }
  }

  if (body.gst?.gstPercentage != null) {
    const n = Number(body.gst.gstPercentage);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      errors.push('GST percentage must be between 0 and 100');
    }
  }

  if (body.gst?.pricesIncludeGst != null && typeof body.gst.pricesIncludeGst !== 'boolean') {
    errors.push('Product price GST mode must be true or false');
  }

  return errors;
};
