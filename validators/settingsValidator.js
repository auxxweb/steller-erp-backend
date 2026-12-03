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

  if (body.invoiceShare?.whatsappMessage != null) {
    if (typeof body.invoiceShare.whatsappMessage !== 'string') {
      errors.push('WhatsApp message must be text');
    } else if (body.invoiceShare.whatsappMessage.length > 1000) {
      errors.push('WhatsApp message cannot exceed 1000 characters');
    }
  }

  if (body.attendance) {
    const attendance = body.attendance;
    if (attendance.geoFenceEnabled != null && typeof attendance.geoFenceEnabled !== 'boolean') {
      errors.push('Location-based attendance must be true or false');
    }

    const lat =
      attendance.latitude === '' || attendance.latitude == null
        ? null
        : Number(attendance.latitude);
    const lng =
      attendance.longitude === '' || attendance.longitude == null
        ? null
        : Number(attendance.longitude);
    const radius =
      attendance.radiusMeters == null ? null : Number(attendance.radiusMeters);

    if (lat != null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
      errors.push('Punch location latitude must be between -90 and 90');
    }
    if (lng != null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) {
      errors.push('Punch location longitude must be between -180 and 180');
    }
    if (radius != null && (!Number.isFinite(radius) || radius < 10 || radius > 50000)) {
      errors.push('Perimeter radius must be between 10 metres and 50 km');
    }
    if (attendance.locationLabel != null && String(attendance.locationLabel).length > 200) {
      errors.push('Location label cannot exceed 200 characters');
    }

    if (attendance.geoFenceEnabled === true) {
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        errors.push('Set a punch location (latitude and longitude) before enabling the perimeter');
      }
      if (!Number.isFinite(radius)) {
        errors.push('Set a perimeter radius before enabling location-based punch');
      }
    }
  }

  return errors;
};
