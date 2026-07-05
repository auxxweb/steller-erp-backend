import { COMBO_STATUS } from '../models/constants/enums.js';

const isValidObjectId = (value) =>
  typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);

const RATE_FIELDS = ['dailyRate', 'weeklyRate', 'monthlyRate'];

const itemHasRate = (pricing = {}) =>
  RATE_FIELDS.some((key) => pricing[key] != null && Number(pricing[key]) > 0);

const validateItems = (items, errors) => {
  if (!items?.length) {
    errors.push('At least one product is required');
    return;
  }
  items.forEach((item, idx) => {
    if (!isValidObjectId(item.product)) {
      errors.push(`items[${idx}].product is invalid`);
    }
    if (item.quantity !== undefined && (Number.isNaN(Number(item.quantity)) || item.quantity < 1)) {
      errors.push(`items[${idx}].quantity must be at least 1`);
    }
    if (!itemHasRate(item.pricing)) {
      errors.push(
        `items[${idx}] needs at least one rental rate (daily, weekly, or monthly)`,
      );
    }
    if (item.pricing) {
      RATE_FIELDS.forEach((field) => {
        if (
          item.pricing[field] !== undefined &&
          (Number.isNaN(Number(item.pricing[field])) || item.pricing[field] < 0)
        ) {
          errors.push(`items[${idx}].pricing.${field} must be a non-negative number`);
        }
      });
    }
  });
};

const validateLegacyPricing = (pricing, errors) => {
  if (!pricing) {
    errors.push('Combo pricing is required');
    return;
  }
  if (!itemHasRate(pricing)) {
    errors.push('At least one rental rate (daily, weekly, or monthly) is required');
  }
};

export const validateCreateCombo = (body) => {
  const errors = [];

  if (!body.name?.trim()) errors.push('Combo name is required');
  if (!body.code?.trim()) errors.push('Combo code is required');
  if (body.status && !Object.values(COMBO_STATUS).includes(body.status)) {
    errors.push('Invalid status');
  }

  validateItems(body.items, errors);

  return errors;
};

export const validateUpdateCombo = (body) => {
  const errors = [];

  if (body.name !== undefined && !body.name?.trim()) {
    errors.push('Name cannot be empty');
  }
  if (body.code !== undefined && !body.code?.trim()) {
    errors.push('Code cannot be empty');
  }
  if (body.items) validateItems(body.items, errors);
  else if (body.pricing) validateLegacyPricing(body.pricing, errors);

  return errors;
};

export const validateComboQuery = (query) => {
  const errors = [];
  const page = Number(query.page);
  const limit = Number(query.limit);

  if (query.page && (Number.isNaN(page) || page < 1)) {
    errors.push('Page must be a positive number');
  }
  if (query.limit && (Number.isNaN(limit) || limit < 1 || limit > 100)) {
    errors.push('Limit must be between 1 and 100');
  }
  if (query.status && !Object.values(COMBO_STATUS).includes(query.status)) {
    errors.push('Invalid status filter');
  }

  return errors;
};

export const validateComboPreview = (body) => {
  const errors = validateCreateCombo({
    ...body,
    name: body.name ?? 'preview',
    code: body.code ?? 'PREVIEW',
  });

  if (body.rateType && !['daily', 'weekly', 'monthly', 'flat'].includes(body.rateType)) {
    errors.push('Invalid rate type');
  }

  return errors;
};

export const validateComboAvailabilityQuery = (query) => {
  const errors = [];
  if (!query.scheduledStartAt) errors.push('scheduledStartAt is required');
  if (!query.scheduledEndAt) errors.push('scheduledEndAt is required');
  if (query.excludeRentalId && !isValidObjectId(query.excludeRentalId)) {
    errors.push('Invalid excludeRentalId');
  }
  return errors;
};
