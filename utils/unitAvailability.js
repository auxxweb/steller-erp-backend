import ProductUnit from '../models/ProductUnit.js';
import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import {
  PRODUCT_UNIT_STATUS,
} from '../models/constants/enums.js';
import {
  RENTAL_BLOCKING_STATUSES,
  RENTAL_ITEM_BLOCKING_STATUSES,
} from './rentalConstants.js';
import { findBusyUnitIds } from './rentalAvailability.js';

export const PERMANENTLY_UNAVAILABLE_UNIT_STATUSES = [
  PRODUCT_UNIT_STATUS.MAINTENANCE,
  PRODUCT_UNIT_STATUS.RETIRED,
  PRODUCT_UNIT_STATUS.LOST,
];

const STALE_STATUSES = [PRODUCT_UNIT_STATUS.RESERVED, PRODUCT_UNIT_STATUS.RENTED];

const idOf = (ref) => {
  if (ref == null) return '';
  if (typeof ref === 'object') return String(ref._id || ref.id || '');
  return String(ref);
};

/**
 * Rank scan matches so unique-code / QR hits beat a colliding serial,
 * and a free unit beats a stale reserved/rented duplicate.
 */
export const rankUnitMatches = (units, { value, preferredBranchId } = {}) => {
  const v = String(value || '').trim().toLowerCase();
  const score = (u) => {
    let s = 0;
    const unique = String(u.uniqueCode || '').trim().toLowerCase();
    const serial = String(u.serialNumber || '').trim().toLowerCase();
    const payload = String(u.qrPayload || '').trim();
    const barcode = String(u.barcode || '').trim().toLowerCase();
    const tag = String(u.assetTag || '').trim().toUpperCase();

    if (unique && unique === v) s += 120;
    if (payload && payload === String(value || '').trim()) s += 110;
    if (serial && serial === v) s += 60;
    if (barcode && barcode === v) s += 40;
    if (tag && tag === String(value || '').trim().toUpperCase()) s += 30;
    if (u.status === PRODUCT_UNIT_STATUS.AVAILABLE) s += 25;
    if (preferredBranchId && idOf(u.branch) === String(preferredBranchId)) s += 12;
    if (PERMANENTLY_UNAVAILABLE_UNIT_STATUSES.includes(u.status)) s -= 80;
    return s;
  };
  return [...units].sort((a, b) => score(b) - score(a) || String(a._id).localeCompare(String(b._id)));
};

export const findHoldingRentalIdsForUnit = async (unitId, { excludeRentalId = null } = {}) => {
  const items = await RentalItem.find({
    productUnit: unitId,
    status: { $in: RENTAL_ITEM_BLOCKING_STATUSES },
  })
    .select('rental')
    .lean();

  const rentalIds = [...new Set(items.map((i) => i.rental?.toString()).filter(Boolean))]
    .filter((id) => !excludeRentalId || id !== String(excludeRentalId));

  if (!rentalIds.length) return [];

  const rentals = await Rental.find({
    _id: { $in: rentalIds },
    status: { $in: RENTAL_BLOCKING_STATUSES },
  })
    .select('_id')
    .lean();

  return rentals.map((r) => r._id.toString());
};

/**
 * If status is reserved/rented but no open rental holds the unit, reset to available.
 * Does not change units held by excludeRentalId (current job).
 */
export const repairStaleUnitStatus = async (unit, { excludeRentalId = null } = {}) => {
  if (!unit || !STALE_STATUSES.includes(unit.status)) return unit;

  const holding = await findHoldingRentalIdsForUnit(unit._id, { excludeRentalId });
  if (holding.length) return unit;

  unit.status = PRODUCT_UNIT_STATUS.AVAILABLE;
  unit.currentRental = null;
  if (typeof unit.save === 'function') {
    await unit.save();
  } else {
    await ProductUnit.updateOne(
      { _id: unit._id },
      { $set: { status: PRODUCT_UNIT_STATUS.AVAILABLE, currentRental: null } },
    );
  }
  return unit;
};

export const isUnitAssignableInWindow = async (
  unit,
  { startAt = null, endAt = null, excludeRentalId = null } = {},
) => {
  if (!unit) return false;
  if (PERMANENTLY_UNAVAILABLE_UNIT_STATUSES.includes(unit.status)) return false;

  if (startAt && endAt) {
    const busyIds = await findBusyUnitIds({ startAt, endAt, excludeRentalId });
    return !busyIds.includes(unit._id.toString());
  }

  const holding = await findHoldingRentalIdsForUnit(unit._id, { excludeRentalId });
  return holding.length === 0;
};

export const annotateUnitJson = async (
  unit,
  { startAt = null, endAt = null, excludeRentalId = null } = {},
) => {
  if (!unit) return null;
  await repairStaleUnitStatus(unit, { excludeRentalId });
  const json = typeof unit.toPublicJSON === 'function' ? unit.toPublicJSON() : unit;
  json.assignable = await isUnitAssignableInWindow(unit, {
    startAt,
    endAt,
    excludeRentalId,
  });
  return json;
};

export const parseWindowQuery = (query = {}) => {
  const startAt = query.startAt || query.scheduledStartAt || null;
  const endAt = query.endAt || query.scheduledEndAt || null;
  const excludeRentalId = query.excludeRentalId || query.rentalId || null;
  return {
    startAt: startAt ? new Date(startAt) : null,
    endAt: endAt ? new Date(endAt) : null,
    excludeRentalId,
  };
};
