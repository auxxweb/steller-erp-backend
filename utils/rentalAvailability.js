import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import ProductUnit from '../models/ProductUnit.js';
import mongoose from 'mongoose';
import {
  PRODUCT_UNIT_STATUS,
} from '../models/constants/enums.js';
import {
  RENTAL_BLOCKING_STATUSES,
  RENTAL_ITEM_BLOCKING_STATUSES,
} from './rentalConstants.js';
import { buildActiveUnitQuery } from './rentalInventoryHelpers.js';

/**
 * Date ranges overlap when startA < endB && endA > startB.
 */
export const rangesOverlap = (startA, endA, startB, endB) => {
  const a0 = new Date(startA).getTime();
  const a1 = new Date(endA).getTime();
  const b0 = new Date(startB).getTime();
  const b1 = new Date(endB).getTime();
  return a0 < b1 && a1 > b0;
};

/**
 * Rentals that block the booking window (company-wide).
 */
export const findOverlappingRentalIds = async ({
  startAt,
  endAt,
  excludeRentalId = null,
}) => {
  const filter = {
    status: { $in: RENTAL_BLOCKING_STATUSES },
    scheduledStartAt: { $lt: new Date(endAt) },
    scheduledEndAt: { $gt: new Date(startAt) },
  };

  if (excludeRentalId) {
    filter._id = { $ne: excludeRentalId };
  }

  const rentals = await Rental.find(filter).select('_id').lean();
  return rentals.map((r) => r._id);
};

/**
 * Serial units already allocated on overlapping rentals (network-wide).
 */
export const findBusyUnitIds = async ({
  startAt,
  endAt,
  excludeRentalId = null,
}) => {
  const rentalIds = await findOverlappingRentalIds({
    startAt,
    endAt,
    excludeRentalId,
  });

  if (!rentalIds.length) return [];

  const items = await RentalItem.find({
    rental: { $in: rentalIds },
    productUnit: { $ne: null },
    status: { $in: RENTAL_ITEM_BLOCKING_STATUSES },
  })
    .select('productUnit')
    .lean();

  return [...new Set(items.map((i) => i.productUnit.toString()))];
};

/**
 * Quantity of a product already reserved/rented in overlapping bookings (network-wide).
 */
export const countAllocatedProductQuantity = async ({
  productId,
  startAt,
  endAt,
  excludeRentalId = null,
}) => {
  const rentalIds = await findOverlappingRentalIds({
    startAt,
    endAt,
    excludeRentalId,
  });

  if (!rentalIds.length) return 0;

  const productObjectId = mongoose.Types.ObjectId.isValid(productId)
    ? new mongoose.Types.ObjectId(productId)
    : productId;

  const result = await RentalItem.aggregate([
    {
      $match: {
        rental: { $in: rentalIds },
        product: productObjectId,
        status: { $in: RENTAL_ITEM_BLOCKING_STATUSES },
      },
    },
    { $group: { _id: null, total: { $sum: '$quantity' } } },
  ]);

  return result[0]?.total || 0;
};

/**
 * List units free for a booking window (date-overlap based).
 * Currently rented units are included when the window does not overlap their rental.
 * @param requireAssignableStatus — when true, only AVAILABLE/RESERVED (immediate pickup/assign)
 * @param locationBranchId — optional: only units physically at this branch
 */
export const findAvailableUnits = async ({
  productId,
  startAt,
  endAt,
  quantity = 1,
  excludeRentalId = null,
  locationBranchId = null,
  requireAssignableStatus = false,
}) => {
  const busyIds = await findBusyUnitIds({
    startAt,
    endAt,
    excludeRentalId,
  });

  const units = await ProductUnit.find({
    ...buildActiveUnitQuery(productId, {
      locationBranchId,
      assignableOnly: requireAssignableStatus,
    }),
    _id: { $nin: busyIds },
  })
    .sort({ status: 1, serialNumber: 1 })
    .limit(quantity)
    .lean();

  return units;
};

const formatConflictDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/**
 * Overlapping bookings for a product in a window — used for pickup-after-return messages.
 */
export const findProductScheduleConflicts = async ({
  productId,
  startAt,
  endAt,
  excludeRentalId = null,
}) => {
  const rentalIds = await findOverlappingRentalIds({
    startAt,
    endAt,
    excludeRentalId,
  });

  if (!rentalIds.length) {
    return { conflicts: [], earliestFreeAt: null };
  }

  const productObjectId = mongoose.Types.ObjectId.isValid(productId)
    ? new mongoose.Types.ObjectId(productId)
    : productId;

  const items = await RentalItem.find({
    rental: { $in: rentalIds },
    product: productObjectId,
    status: { $in: RENTAL_ITEM_BLOCKING_STATUSES },
  })
    .select('rental')
    .lean();

  const conflictingRentalIds = [...new Set(items.map((i) => i.rental.toString()))];
  if (!conflictingRentalIds.length) {
    return { conflicts: [], earliestFreeAt: null };
  }

  const rentals = await Rental.find({ _id: { $in: conflictingRentalIds } })
    .select('rentalNumber scheduledStartAt scheduledEndAt status')
    .sort({ scheduledEndAt: 1 })
    .lean();

  const conflicts = rentals.map((r) => ({
    rentalId: r._id,
    rentalNumber: r.rentalNumber,
    status: r.status,
    scheduledStartAt: r.scheduledStartAt,
    scheduledEndAt: r.scheduledEndAt,
  }));

  const latestEnd = conflicts.reduce((max, c) => {
    const t = new Date(c.scheduledEndAt).getTime();
    return Number.isNaN(t) ? max : Math.max(max, t);
  }, 0);

  return {
    conflicts,
    earliestFreeAt: latestEnd ? new Date(latestEnd) : null,
  };
};

export const buildScheduleConflictMessage = ({ earliestFreeAt, productName = null } = {}) => {
  const when = formatConflictDate(earliestFreeAt);
  const subject = productName ? `"${productName}"` : 'This product';
  if (when) {
    return `${subject} is already rented until ${when}. Set pickup time after the return time.`;
  }
  return `${subject} is already booked for overlapping dates. Change the pickup time to after the existing return time.`;
};

/**
 * Validate product availability for a booking window (network pool).
 */
export const validateProductAvailability = async ({
  productId,
  quantity,
  startAt,
  endAt,
  excludeRentalId = null,
  locationBranchId = null,
}) => {
  const allocated = await countAllocatedProductQuantity({
    productId,
    startAt,
    endAt,
    excludeRentalId,
  });

  const totalUnits = await ProductUnit.countDocuments(
    buildActiveUnitQuery(productId, { locationBranchId }),
  );

  const availableCount = Math.max(0, totalUnits - allocated);
  const availableUnits = await findAvailableUnits({
    productId,
    startAt,
    endAt,
    quantity,
    excludeRentalId,
    locationBranchId,
  });

  const isAvailable = availableCount >= quantity && availableUnits.length >= quantity;

  let error = null;
  let earliestFreeAt = null;
  if (!isAvailable && allocated > 0) {
    const conflicts = await findProductScheduleConflicts({
      productId,
      startAt,
      endAt,
      excludeRentalId,
    });
    earliestFreeAt = conflicts.earliestFreeAt;
    error = buildScheduleConflictMessage({ earliestFreeAt });
  } else if (!isAvailable) {
    error = `Insufficient stock for selected dates (${availableCount} available, ${quantity} needed)`;
  }

  return {
    productId,
    requested: quantity,
    totalUnits,
    allocatedInWindow: allocated,
    availableCount,
    assignableUnits: availableUnits,
    isAvailable,
    earliestFreeAt,
    error,
  };
};
