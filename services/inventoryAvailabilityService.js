import Product from '../models/Product.js';
import ProductUnit from '../models/ProductUnit.js';
import Maintenance from '../models/Maintenance.js';
import Combo from '../models/Combo.js';
import {
  PRODUCT_UNIT_STATUS,
  MAINTENANCE_STATUS,
} from '../models/constants/enums.js';
import {
  rangesOverlap,
  findOverlappingRentalIds,
  findBusyUnitIds,
  countAllocatedProductQuantity,
  findAvailableUnits,
  validateProductAvailability,
  findProductScheduleConflicts,
  buildScheduleConflictMessage,
} from '../utils/rentalAvailability.js';
import { validateComboAvailability } from '../utils/comboAvailability.js';

export {
  rangesOverlap,
  findOverlappingRentalIds,
  findBusyUnitIds,
  countAllocatedProductQuantity,
  findAvailableUnits,
  validateProductAvailability,
  findProductScheduleConflicts,
  buildScheduleConflictMessage,
  validateComboAvailability,
};

/**
 * Unit statuses that never count as rentable for a future booking window.
 * RENTED is intentionally excluded — date overlap decides whether a rented unit
 * can be prebooked for a later pickup.
 */
export const UNAVAILABLE_UNIT_STATUSES = [
  PRODUCT_UNIT_STATUS.MAINTENANCE,
  PRODUCT_UNIT_STATUS.RETIRED,
  PRODUCT_UNIT_STATUS.LOST,
];

const productUnitIds = async (productId, locationBranchId = null) => {
  const filter = { product: productId };
  if (locationBranchId) filter.branch = locationBranchId;
  return ProductUnit.find(filter).distinct('_id');
};

/**
 * Units blocked by maintenance (network-wide, filtered to a product).
 */
export const findMaintenanceBlockedUnitIds = async ({
  productId,
  startAt,
  endAt,
  locationBranchId = null,
}) => {
  const unitIds = await productUnitIds(productId, locationBranchId);
  if (!unitIds.length) return [];

  const start = new Date(startAt);
  const end = new Date(endAt);

  const tickets = await Maintenance.find({
    productUnit: { $in: unitIds },
    status: { $in: [MAINTENANCE_STATUS.SCHEDULED, MAINTENANCE_STATUS.IN_PROGRESS] },
    $or: [
      { scheduledAt: { $lte: end }, completedAt: null },
      {
        startedAt: { $lte: end },
        completedAt: { $gte: start },
      },
    ],
  })
    .select('productUnit')
    .lean();

  return [...new Set(tickets.map((t) => t.productUnit?.toString()).filter(Boolean))];
};

/**
 * Central availability check for a product in a booking window (network pool).
 * @param locationBranchId — optional: only count units physically at this branch
 */
export const checkProductAvailability = async ({
  branchId: _branchId,
  productId,
  quantity,
  startAt,
  endAt,
  excludeRentalId = null,
  locationBranchId = null,
  productUnitId = null,
}) => {
  const location = locationBranchId || null;

  if (productUnitId) {
    const unit = await ProductUnit.findById(productUnitId).lean();
    if (!unit || unit.product.toString() !== productId.toString()) {
      return {
        productId,
        requested: quantity,
        totalUnits: 0,
        allocatedInWindow: 0,
        availableCount: 0,
        assignableUnits: [],
        maintenanceBlocked: 0,
        unavailableUnitCount: 0,
        isAvailable: false,
        error: 'Selected serial does not match this product',
      };
    }

    const busyIds = await findBusyUnitIds({ startAt, endAt, excludeRentalId });
    const maintenanceIds = await findMaintenanceBlockedUnitIds({
      productId,
      startAt,
      endAt,
      locationBranchId: location,
    });

    const permanentlyUnavailable = UNAVAILABLE_UNIT_STATUSES.includes(unit.status);
    const busyInWindow = busyIds.includes(unit._id.toString());
    const inMaintenance = maintenanceIds.includes(unit._id.toString());

    let error = null;
    let earliestFreeAt = null;
    if (permanentlyUnavailable) {
      error = `Unit is ${unit.status} and cannot be rented`;
    } else if (busyInWindow || inMaintenance) {
      const conflicts = await findProductScheduleConflicts({
        productId,
        startAt,
        endAt,
        excludeRentalId,
      });
      earliestFreeAt = conflicts.earliestFreeAt;
      error = buildScheduleConflictMessage({ earliestFreeAt });
    }

    const assignable = !permanentlyUnavailable && !busyInWindow && !inMaintenance;

    return {
      productId,
      productUnitId,
      requested: quantity,
      totalUnits: 1,
      allocatedInWindow: busyInWindow ? 1 : 0,
      availableCount: assignable ? 1 : 0,
      assignableUnits: assignable ? [unit] : [],
      maintenanceBlocked: inMaintenance ? 1 : 0,
      unavailableUnitCount: permanentlyUnavailable ? 1 : 0,
      isAvailable: assignable && quantity <= 1,
      earliestFreeAt,
      error,
    };
  }

  const base = await validateProductAvailability({
    productId,
    quantity,
    startAt,
    endAt,
    excludeRentalId,
    locationBranchId: location,
  });

  const [maintenanceIds, unavailableUnits] = await Promise.all([
    findMaintenanceBlockedUnitIds({
      productId,
      startAt,
      endAt,
      locationBranchId: location,
    }),
    ProductUnit.countDocuments({
      product: productId,
      ...(location ? { branch: location } : {}),
      status: { $in: UNAVAILABLE_UNIT_STATUSES },
    }),
  ]);

  const busyIds = await findBusyUnitIds({
    startAt,
    endAt,
    excludeRentalId,
  });

  const blockedSet = new Set([...maintenanceIds, ...busyIds]);

  const assignableUnits = base.assignableUnits.filter(
    (u) => !blockedSet.has(u._id.toString()),
  );

  const effectiveAvailable = Math.max(0, base.availableCount - maintenanceIds.length);
  const isAvailable =
    base.isAvailable &&
    assignableUnits.length >= quantity &&
    effectiveAvailable >= quantity;

  let error = null;
  let earliestFreeAt = null;
  if (!isAvailable) {
    const conflicts = await findProductScheduleConflicts({
      productId,
      startAt,
      endAt,
      excludeRentalId,
    });
    earliestFreeAt = conflicts.earliestFreeAt;
    if (conflicts.conflicts.length > 0) {
      error = buildScheduleConflictMessage({ earliestFreeAt });
    } else if (unavailableUnits > 0 && effectiveAvailable < quantity) {
      error = 'Not enough units available (some are in maintenance, retired, or lost)';
    } else {
      error = `Insufficient stock for selected dates (${effectiveAvailable} available, ${quantity} needed)`;
    }
  }

  return {
    ...base,
    assignableUnits,
    maintenanceBlocked: maintenanceIds.length,
    unavailableUnitCount: unavailableUnits,
    isAvailable,
    earliestFreeAt,
    error,
  };
};

/**
 * Full booking window validation for products + optional combo.
 */
export const checkBookingAvailability = async ({
  branchId,
  startAt,
  endAt,
  combo = null,
  lines = [],
  excludeRentalId = null,
}) => {
  let comboResult = null;
  if (combo) {
    const comboDoc =
      typeof combo === 'object' && combo.items
        ? combo
        : await Combo.findById(combo);

    if (!comboDoc) {
      comboResult = { isAvailable: false, error: 'Combo not found' };
    } else {
      comboResult = await validateComboAvailability({
        combo: comboDoc,
        startAt,
        endAt,
        excludeRentalId,
      });
    }
  }

  const productResults = await Promise.all(
    lines.map(async (line) =>
      checkProductAvailability({
        branchId,
        productId: line.product,
        quantity: line.quantity || 1,
        startAt,
        endAt,
        excludeRentalId,
        productUnitId: line.productUnit || null,
      }),
    ),
  );

  const allAvailable =
    productResults.every((r) => r.isAvailable) &&
    (!comboResult || comboResult.isAvailable);

  return {
    available: allAvailable,
    window: { startAt, endAt },
    products: productResults,
    combo: comboResult,
  };
};
