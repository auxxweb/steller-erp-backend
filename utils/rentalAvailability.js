import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import ProductUnit from '../models/ProductUnit.js';
import mongoose from 'mongoose';
import {
  PRODUCT_UNIT_STATUS,
  RENTAL_STATUS,
  RENTAL_TYPE,
} from '../models/constants/enums.js';
import Product from '../models/Product.js';
import {
  OUT_ON_RENT_STATUSES,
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
    $or: [
      { scheduledEndAt: { $gt: new Date(startAt) } },
      // Gear already handed over and not yet back (e.g. overdue return) keeps
      // blocking its units past the scheduled end until it is actually returned.
      {
        status: { $in: OUT_ON_RENT_STATUSES },
        scheduledEndAt: { $lt: new Date() },
        $or: [{ actualStartAt: { $ne: null } }, { pickedUpAt: { $ne: null } }],
      },
    ],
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
  if (earliestFreeAt && new Date(earliestFreeAt).getTime() <= Date.now()) {
    return `${subject} is still out on an overdue rental and has not been returned yet.`;
  }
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


/** Prebook statuses that can hold stock before pickup (and can still be cancelled). */
export const PREBOOK_HOLD_STATUSES = [
  RENTAL_STATUS.RESERVED,
  RENTAL_STATUS.CONFIRMED,
  RENTAL_STATUS.OVERDUE,
];

const toProductObjectId = (productId) =>
  mongoose.Types.ObjectId.isValid(String(productId))
    ? new mongoose.Types.ObjectId(String(productId))
    : productId;

/**
 * Pre-bookings (not yet picked up) that hold quantity or serials of a product in
 * the booking window. Used to show the user which bookings block stock, so a
 * no-show prebook can be cancelled and its hold released.
 */
export const findPrebookHoldsForProduct = async ({
  productId,
  startAt,
  endAt,
  excludeRentalId = null,
}) => {
  if (!productId || !startAt || !endAt) return [];

  const rentalIds = await findOverlappingRentalIds({ startAt, endAt, excludeRentalId });
  if (!rentalIds.length) return [];

  const productOid = toProductObjectId(productId);
  const items = await RentalItem.find({
    rental: { $in: rentalIds },
    product: productOid,
    status: { $in: RENTAL_ITEM_BLOCKING_STATUSES },
  })
    .select('rental quantity productUnit')
    .populate('productUnit', 'serialNumber uniqueCode')
    .lean();
  if (!items.length) return [];

  const holdingRentalIds = [...new Set(items.map((i) => i.rental.toString()))];
  const [rentals, product] = await Promise.all([
    Rental.find({
      _id: { $in: holdingRentalIds },
      rentalType: RENTAL_TYPE.PREBOOK,
      status: { $in: PREBOOK_HOLD_STATUSES },
      actualStartAt: null,
      pickedUpAt: null,
    })
      .select('rentalNumber status scheduledStartAt scheduledEndAt reservationExpiresAt branch customer createdAt')
      .populate('customer', 'name phone')
      .populate('branch', 'name code')
      .lean(),
    Product.findById(productOid).select('name sku').lean(),
  ]);

  const now = Date.now();
  return rentals
    .map((r) => {
      const rentalItems = items.filter((i) => i.rental.toString() === r._id.toString());
      const units = rentalItems
        .filter((i) => i.productUnit)
        .map((i) => ({
          id: i.productUnit._id.toString(),
          serialNumber: i.productUnit.serialNumber,
          uniqueCode: i.productUnit.uniqueCode || null,
        }));
      return {
        rentalId: r._id.toString(),
        rentalNumber: r.rentalNumber,
        status: r.status,
        scheduledStartAt: r.scheduledStartAt,
        scheduledEndAt: r.scheduledEndAt,
        createdAt: r.createdAt,
        /** Pickup time has passed and the customer has not collected the gear. */
        isNoShow: r.status === RENTAL_STATUS.OVERDUE || new Date(r.scheduledStartAt).getTime() < now,
        branch: r.branch
          ? { id: r.branch._id.toString(), name: r.branch.name, code: r.branch.code }
          : null,
        customer: r.customer
          ? { id: r.customer._id.toString(), name: r.customer.name, phone: r.customer.phone }
          : null,
        product: product
          ? { id: product._id.toString(), name: product.name, sku: product.sku }
          : { id: String(productId) },
        quantity: rentalItems.reduce((sum, i) => sum + (i.quantity || 1), 0),
        units,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isNoShow) - Number(a.isNoShow) ||
        new Date(a.scheduledStartAt) - new Date(b.scheduledStartAt),
    );
};

/** Merge hold lists from several availability results (one entry per prebook + product). */
export const collectPrebookHolds = (results = []) => {
  const seen = new Map();
  results.forEach((r) => {
    (r?.prebookHolds || []).forEach((h) => {
      const key = `${h.rentalId}:${h.product?.id}`;
      if (!seen.has(key)) seen.set(key, h);
    });
  });
  return [...seen.values()];
};
