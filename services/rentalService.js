import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import Customer from '../models/Customer.js';
import Branch from '../models/Branch.js';
import Product from '../models/Product.js';
import ProductUnit from '../models/ProductUnit.js';
import Combo from '../models/Combo.js';
import { buildComboRentalLines } from './comboService.js';
import {
  COMBO_STATUS,
  PRODUCT_STATUS,
  PRODUCT_UNIT_STATUS,
  RENTAL_STATUS,
  RENTAL_ITEM_STATUS,
  RENTAL_TYPE,
  ROLES,
} from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { applyComboUnitAssignments } from '../utils/comboUnitAssignments.js';
import { applyDatePeriodFilter } from '../utils/datePeriodFilters.js';
import {
  applyEmployeeRentalScope,
  assertEmployeeRentalAccess,
  toBranchObjectId,
  branchRefIdString,
} from '../utils/employeeScope.js';
import { generateRentalNumber } from '../utils/rentalNumber.js';
import {
  computeDurationDays,
  computeLineAmounts,
  aggregateRentalAmounts,
  resolveUnitRate,
  computeLateFee,
  computeRentalBalanceDue,
} from '../utils/rentalPricing.js';
import { validateProductAvailability } from '../utils/rentalAvailability.js';
import {
  countActiveProductUnitsByProductIds,
  rentalItemHasUnit,
  toObjectIds,
} from '../utils/rentalInventoryHelpers.js';
import {
  availabilityConflictError,
  checkBookingAvailability,
} from './inventoryAvailabilityService.js';
import { assertCustomerCanBook, canOverrideCustomerBlock } from './riskEngineService.js';
import { recalculateCustomerRisk } from './customerService.js';
import {
  DEFAULT_RESERVATION_TTL_MINUTES,
  RENTAL_BLOCKING_STATUSES,
  assertRentalTransition,
  buildRentalOverviewBuckets,
} from '../utils/rentalConstants.js';
import {
  allocateUnitsForRental,
  assignUnitsAtPickup,
  releaseRentalUnits,
  pickupRentalUnits,
  returnRentalUnits,
  runWithTransaction,
} from './rentalAllocationService.js';
import { mergeInvoiceIntoRentalAmounts } from '../utils/invoiceRentalSync.js';
import { toPublicJson } from '../utils/modelPublicJson.js';
import {
  defaultInvoiceGstRate,
  rentalLineTaxRate,
} from '../utils/gstPolicy.js';
import { getOrganizationSettings } from './settingsService.js';

/** Allow small clock differences between browser and server for "now" pickups. */
const PAST_START_TOLERANCE_MS = 15 * 60 * 1000;

const RENTAL_POPULATE = [
  { path: 'branch', select: 'name code' },
  { path: 'customer', select: 'name phone email status' },
  { path: 'combo', select: 'name code' },
  { path: 'guarantor', select: 'name phone' },
  { path: 'handledBy', select: 'name email' },
  { path: 'createdBy', select: 'name email' },
  { path: 'pickedUpBy', select: 'name email' },
  { path: 'returnedBy', select: 'name email' },
  { path: 'extendedBy', select: 'name email' },
  {
    path: 'invoice',
    select: 'amounts status invoiceNumber createdBy',
    populate: { path: 'createdBy', select: 'name email' },
  },
];

const ITEM_POPULATE = [
  { path: 'product', select: 'name sku pricing status' },
  { path: 'productUnit', select: 'serialNumber uniqueCode status qrPayload' },
  { path: 'combo', select: 'name code' },
];

export const resolveBranchId = (actor, branchFromPayload) => {
  if (actor.role === ROLES.BRANCH_ADMIN || actor.role === ROLES.EMPLOYEE) {
    const branchId = toBranchObjectId(actor.branch);
    if (!branchId) throw new AppError('No branch assigned to your account', 403);
    return branchId;
  }
  if (actor.role === ROLES.SUPER_ADMIN) {
    const branchId = toBranchObjectId(branchFromPayload);
    if (!branchId) throw new AppError('branch is required', 400);
    return branchId;
  }
  throw new AppError('You do not have permission for this action', 403);
};

const buildRentalFilter = async (actor, query = {}) => {
  let filter = {};

  if (actor.role === ROLES.BRANCH_ADMIN || actor.role === ROLES.EMPLOYEE) {
    const branchId = toBranchObjectId(actor.branch);
    if (!branchId) throw new AppError('No branch assigned to your account', 403);
    filter.branch = branchId;
  } else if (query.branch) {
    const branchId = toBranchObjectId(query.branch);
    if (branchId) filter.branch = branchId;
  }

  if (query.status) {
    const statuses = String(query.status)
      .split(',')
      .map((s) => s.trim())
      .filter((s) => Object.values(RENTAL_STATUS).includes(s));
    if (statuses.length === 1) filter.status = statuses[0];
    else if (statuses.length > 1) filter.status = { $in: statuses };
  }
  if (query.customer) filter.customer = query.customer;

  if (query.rentalType && Object.values(RENTAL_TYPE).includes(query.rentalType)) {
    filter.rentalType = query.rentalType;
  }

  // Returns queue: only rentals that already left the shop (exclude late-pickup overdue).
  if (query.requireStarted === true || query.requireStarted === 'true') {
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { actualStartAt: { $ne: null } },
          { pickedUpAt: { $ne: null } },
        ],
      },
    ];
  }

  // Pickup queue: exclude gear-out overdue (already started) from late-pickup overdue.
  if (query.awaitingPickup === true || query.awaitingPickup === 'true') {
    filter.$and = [
      ...(filter.$and || []),
      {
        $and: [
          { $or: [{ actualStartAt: null }, { actualStartAt: { $exists: false } }] },
          { $or: [{ pickedUpAt: null }, { pickedUpAt: { $exists: false } }] },
        ],
      },
    ];
  }

  if (query.period) {
    const dateField = ['createdAt', 'scheduledStartAt', 'scheduledEndAt'].includes(query.dateField)
      ? query.dateField
      : 'createdAt';
    applyDatePeriodFilter(filter, query, dateField);
  } else if (query.from || query.to) {
    filter.scheduledStartAt = {};
    if (query.from) filter.scheduledStartAt.$gte = new Date(query.from);
    if (query.to) {
      filter.scheduledEndAt = { ...(filter.scheduledEndAt || {}), $lte: new Date(query.to) };
    }
  }

  if (query.search?.trim()) {
    const term = query.search.trim();
    const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchOr = [{ rentalNumber: regex }, { notes: regex }];

    const [customers, products, units, combos] = await Promise.all([
      Customer.find({
        $or: [{ name: regex }, { phone: regex }, { email: regex }, { company: regex }],
      })
        .select('_id')
        .lean(),
      Product.find({ $or: [{ name: regex }, { sku: regex }] })
        .select('_id')
        .lean(),
      ProductUnit.find({
        $or: [{ serialNumber: regex }, { uniqueCode: regex }, { assetTag: regex }, { barcode: regex }],
      })
        .select('_id')
        .lean(),
      Combo.find({ $or: [{ name: regex }, { code: regex }] })
        .select('_id')
        .lean(),
    ]);

    if (customers.length) {
      searchOr.push({ customer: { $in: customers.map((c) => c._id) } });
    }
    if (combos.length) {
      searchOr.push({ combo: { $in: combos.map((c) => c._id) } });
    }

    const rentalIdSet = new Set();
    const productIds = products.map((p) => p._id);
    const unitIds = units.map((u) => u._id);

    if (productIds.length || unitIds.length) {
      const itemFilter = { $or: [] };
      if (productIds.length) itemFilter.$or.push({ product: { $in: productIds } });
      if (unitIds.length) itemFilter.$or.push({ productUnit: { $in: unitIds } });
      const items = await RentalItem.find(itemFilter).select('rental').lean();
      items.forEach((item) => rentalIdSet.add(item.rental.toString()));
    }

    if (rentalIdSet.size) {
      searchOr.push({ _id: { $in: [...rentalIdSet] } });
    }

    if (/^[a-f\d]{24}$/i.test(term)) {
      searchOr.push({ _id: term });
    }

    filter.$and = [...(filter.$and || []), { $or: searchOr }];
  }

  filter = await applyEmployeeRentalScope(filter, actor);
  return filter;
};

/**
 * Mark rentals overdue when:
 * - Gear is out (active/picked_up) past scheduled return, or
 * - Prebook is still reserved/confirmed past its scheduled pickup time.
 * Late pickup stays pickable — reservation expiry must not block pickup.
 */
export const syncRentalOverdueStatus = async (rental) => {
  if (rental.status === RENTAL_STATUS.OVERDUE) return rental;

  const now = new Date();

  if ([RENTAL_STATUS.ACTIVE, RENTAL_STATUS.PICKED_UP].includes(rental.status)) {
    if (!rental.scheduledEndAt || now <= new Date(rental.scheduledEndAt)) {
      return rental;
    }
    rental.status = RENTAL_STATUS.OVERDUE;
    await rental.save();
    return rental;
  }

  if (
    [RENTAL_STATUS.RESERVED, RENTAL_STATUS.CONFIRMED].includes(rental.status) &&
    rental.rentalType === RENTAL_TYPE.PREBOOK
  ) {
    // Late pickup = scheduled pickup time has passed. The short reservation hold
    // (reservationExpiresAt) must not mark a future-dated prebook overdue.
    const pastScheduledStart =
      rental.scheduledStartAt && now > new Date(rental.scheduledStartAt);
    if (!pastScheduledStart) return rental;

    rental.status = RENTAL_STATUS.OVERDUE;
    await rental.save();
  }

  return rental;
};

/** Bulk sync so list/queue views show overdue without opening each rental. */
export const syncOverdueRentalsBulk = async () => {
  const now = new Date();

  await Rental.updateMany(
    {
      status: { $in: [RENTAL_STATUS.ACTIVE, RENTAL_STATUS.PICKED_UP] },
      scheduledEndAt: { $lt: now },
    },
    { $set: { status: RENTAL_STATUS.OVERDUE } },
  );

  await Rental.updateMany(
    {
      status: { $in: [RENTAL_STATUS.RESERVED, RENTAL_STATUS.CONFIRMED] },
      rentalType: RENTAL_TYPE.PREBOOK,
      scheduledStartAt: { $lt: now },
    },
    { $set: { status: RENTAL_STATUS.OVERDUE } },
  );
};

const loadRentalForActor = async (id, actor) => {
  const rental = await Rental.findById(id).populate(RENTAL_POPULATE);
  if (!rental) throw new AppError('Rental not found', 404);

  const rentalBranchId = branchRefIdString(rental.branch);
  const actorBranchId = branchRefIdString(actor.branch);
  const branchRoles = [ROLES.BRANCH_ADMIN, ROLES.EMPLOYEE];

  if (branchRoles.includes(actor.role) && rentalBranchId !== actorBranchId) {
    throw new AppError('You do not have access to this rental', 403);
  }

  await assertEmployeeRentalAccess(rental, actor);

  await syncRentalOverdueStatus(rental);
  return rental;
};

const loadRentalItems = async (rentalId) =>
  RentalItem.find({ rental: rentalId }).populate(ITEM_POPULATE);

/**
 * Rental inventory is tracked per serial (ProductUnit) under a product master.
 * All units are in the company pool; branch on unit = current physical location.
 */
const assertSerialInventoryForLines = async (lines, _fulfillmentBranchId, options = {}) => {
  const { requireSerialAssignment = false } = options;

  const productIds = [...new Set(lines.map((l) => l.product?.toString?.() || l.product))];
  const unitIds = [
    ...new Set(
      lines
        .filter((l) => l.productUnit)
        .map((l) => l.productUnit?.toString?.() || l.productUnit),
    ),
  ];
  const [products, unitCountByProduct, unitDocs] = await Promise.all([
    Product.find({ _id: { $in: toObjectIds(productIds) } }).populate('branch', 'code'),
    countActiveProductUnitsByProductIds(productIds),
    unitIds.length ? ProductUnit.find({ _id: { $in: toObjectIds(unitIds) } }) : Promise.resolve([]),
  ]);
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));
  const unitMap = new Map(unitDocs.map((u) => [u._id.toString(), u]));
  const seenUnitIds = new Set();

  for (const line of lines) {
    const productId = line.product?.toString?.() || line.product;
    const product = productMap.get(String(productId));
    if (!product) throw new AppError('Product not found', 404);

    if (!product.trackUnits) {
      throw new AppError(
        `Product "${product.name}" must track serial units for rentals. Enable unit tracking on the product.`,
        400,
      );
    }

    const unitCount = unitCountByProduct.get(String(productId)) || 0;
    const unitId = line.productUnit?.toString?.() || line.productUnit;
    const assignedUnit = unitId ? unitMap.get(String(unitId)) : null;

    if (unitId) {
      if (seenUnitIds.has(String(unitId))) {
        throw new AppError(
          'The same serial number cannot be used on more than one product line',
          400,
        );
      }
      seenUnitIds.add(String(unitId));
    }

    if (unitCount === 0 && !assignedUnit) {
      throw new AppError(
        `Product "${product.name}" has no serial units. Open the product → Serial units → Add unit.`,
        400,
      );
    }

    const quantity = line.quantity || 1;
    if (requireSerialAssignment && quantity === 1 && !line.productUnit) {
      throw new AppError(
        `Direct rental requires a serial number for "${product.name}". Select or scan a unit.`,
        400,
      );
    }

    if (line.productUnit) {
      const unit = assignedUnit;
      if (!unit) throw new AppError('Serial unit not found', 404);
      if (unit.product.toString() !== product._id.toString()) {
        throw new AppError(
          `Serial ${unit.serialNumber} does not belong to product "${product.name}"`,
          400,
        );
      }
    }
  }
};

export const resolveRentalSchedule = (payload) => {
  const rentalType = payload.rentalType || RENTAL_TYPE.DIRECT;
  let startAt;
  if (rentalType === RENTAL_TYPE.DIRECT) {
    startAt = new Date();
  } else {
    startAt = new Date(payload.scheduledStartAt);
    if (Number.isNaN(startAt.getTime())) {
      throw new AppError('Invalid scheduledStartAt', 400);
    }
  }
  const endAt = new Date(payload.scheduledEndAt);
  if (Number.isNaN(endAt.getTime())) {
    throw new AppError('Invalid scheduledEndAt', 400);
  }
  return { rentalType, startAt, endAt };
};

/**
 * Expand combo + line items into normalized booking lines.
 * @param comboItems — optional adjusted combo composition [{ product, quantity }]
 */
export const buildBookingLines = async ({
  branchId,
  comboId,
  items = [],
  comboItems = null,
  comboUnits = [],
  scheduledStartAt,
  scheduledEndAt,
  rateType = 'daily',
}) => {
  const lines = [];

  if (comboId) {
    let comboLines = await buildComboRentalLines({
      comboId,
      branchId,
      scheduledStartAt,
      scheduledEndAt,
      rateType,
      itemOverrides: comboItems,
    });
    comboLines = applyComboUnitAssignments(comboLines, comboUnits);
    lines.push(...comboLines);
  }

  for (const row of items) {
    lines.push({
      product: row.product,
      productUnit: row.productUnit,
      quantity: row.quantity || 1,
      combo: row.combo || null,
      rateType: row.rateType || 'daily',
      unitRate: row.unitRate,
      lineDiscount: row.lineDiscount || 0,
    });
  }

  if (!lines.length) {
    throw new AppError('At least one product or combo is required', 400);
  }

  return lines;
};

export const checkAvailability = async (payload, actor) => {
  const fulfillmentBranchId = resolveBranchId(actor, payload.branch);
  const { rentalType, startAt, endAt } = resolveRentalSchedule(payload);
  if (endAt <= startAt) {
    throw new AppError('End date must be after start date', 400);
  }

  const lines = await buildBookingLines({
    branchId: fulfillmentBranchId,
    comboId: payload.combo,
    items: payload.items || [],
    comboItems: payload.comboItems || null,
    comboUnits: payload.comboUnits || [],
    scheduledStartAt: startAt,
    scheduledEndAt: endAt,
    rateType: payload.rateType || 'daily',
  });

  await assertSerialInventoryForLines(lines, fulfillmentBranchId, {
    requireSerialAssignment: rentalType === RENTAL_TYPE.DIRECT,
  });

  return checkBookingAvailability({
    branchId: fulfillmentBranchId,
    startAt,
    endAt,
    combo: null,
    lines,
    excludeRentalId: payload.excludeRentalId,
  });
};

const createLineItems = async ({ rental, lines, durationDays, taxRate, session }) => {
  const opts = session ? { session } : {};

  const productIds = [...new Set(lines.map((l) => l.product?.toString?.() || l.product))];
  const unitIds = lines.filter((l) => l.productUnit).map((l) => l.productUnit);
  const [productDocs, unitDocs] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).session(session || null),
    unitIds.length
      ? ProductUnit.find({ _id: { $in: unitIds } }).session(session || null)
      : Promise.resolve([]),
  ]);
  const productMap = new Map(productDocs.map((p) => [p._id.toString(), p]));
  const unitMap = new Map(unitDocs.map((u) => [u._id.toString(), u]));
  const itemDocs = [];

  for (const line of lines) {
    const productId = line.product?.toString?.() || line.product;
    const product = productMap.get(productId);
    if (!product) throw new AppError('Product not found', 404);
    if (product.status !== PRODUCT_STATUS.ACTIVE) {
      throw new AppError(`Product ${product.name} is not active`, 400);
    }

    let inventoryBranch = product.branch;
    if (line.productUnit) {
      const unit = unitMap.get(line.productUnit.toString());
      if (unit?.branch) inventoryBranch = unit.branch;
    }

    const unitRate =
      line.unitRate ??
      resolveUnitRate(line.pricingSource || product.pricing, line.rateType);

    const amounts = computeLineAmounts({
      unitRate,
      quantity: line.quantity,
      durationDays,
      rateType: line.rateType,
      lineDiscount: line.lineDiscount || 0,
      taxRate,
    });

    itemDocs.push({
      rental: rental._id,
      branch: rental.branch,
      inventoryBranch,
      product: product._id,
      productUnit: line.productUnit || null,
      combo: line.combo || null,
      quantity: line.quantity,
      rateType: line.rateType,
      unitRate,
      durationDays,
      ...amounts,
      status: RENTAL_ITEM_STATUS.PENDING,
    });
  }

  if (!itemDocs.length) return [];

  const created = await RentalItem.insertMany(itemDocs, opts);
  return created;
};

export const getRentalStats = async (actor, query = {}) => {
  const filter = await buildRentalFilter(actor, query);

  const [statusCounts, total, overview] = await Promise.all([
    Rental.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Rental.countDocuments(filter),
    buildRentalOverviewBuckets(Rental, filter),
  ]);

  const byStatus = Object.values(RENTAL_STATUS).reduce((a, s) => ({ ...a, [s]: 0 }), {});
  statusCounts.forEach(({ _id, count }) => {
    if (_id) byStatus[_id] = count;
  });

  return {
    total,
    byStatus,
    overview: {
      activeRentals: overview.activeRentals,
      activeBookings: overview.activeBookings,
      overdueReturns: overview.overdueReturns,
      overduePickups: overview.overduePickups,
      closed: overview.closed,
    },
  };
};

const rentalToPublicJSON = (rental) => {
  const json = toPublicJson(Rental, rental);
  json.amounts = mergeInvoiceIntoRentalAmounts(rental);
  return json;
};

export const listRentals = async (query, actor) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 10));
  const skip = (page - 1) * limit;
  await syncOverdueRentalsBulk();
  const filter = await buildRentalFilter(actor, query);
  const SORTABLE_FIELDS = [
    'scheduledStartAt',
    'scheduledEndAt',
    'createdAt',
    'updatedAt',
    'rentalNumber',
    'status',
    'pickedUpAt',
    'returnedAt',
    'amounts.total',
  ];
  const sortField = SORTABLE_FIELDS.includes(query.sortBy) ? query.sortBy : 'scheduledStartAt';
  const sortOrder = query.sortOrder === 'asc' ? 1 : -1;

  const [rentals, total] = await Promise.all([
    Rental.find(filter)
      .populate(RENTAL_POPULATE)
      .sort({ [sortField]: sortOrder })
      .skip(skip)
      .limit(limit)
      .lean(),
    Rental.countDocuments(filter),
  ]);

  return {
    rentals: rentals.map((r) => rentalToPublicJSON(r)),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
};

export const getRentalById = async (id, actor, { includeItems = true } = {}) => {
  const rental = await loadRentalForActor(id, actor);
  const result = { rental: rentalToPublicJSON(rental) };

  if (includeItems) {
    const items = await loadRentalItems(rental._id);
    result.items = items.map((i) => i.toPublicJSON());
  }

  return result;
};

export const createRental = async (payload, actor) => {
  const branchId = resolveBranchId(actor, payload.branch);
  const branch = await Branch.findById(branchId);
  if (!branch) throw new AppError('Branch not found', 404);

  const customer = await Customer.findById(payload.customer);
  if (!customer) throw new AppError('Customer not found', 404);
  await assertCustomerCanBook(payload.customer, {
    allowOverride: canOverrideCustomerBlock(actor, payload.riskOverride),
  });

  const { rentalType, startAt, endAt } = resolveRentalSchedule(payload);
  const requireSerialAssignment = rentalType === RENTAL_TYPE.DIRECT;

  if (endAt <= startAt) throw new AppError('End date must be after start date', 400);
  if (
    rentalType === RENTAL_TYPE.PREBOOK &&
    startAt.getTime() < Date.now() - PAST_START_TOLERANCE_MS
  ) {
    throw new AppError('Pickup time for a pre-booking cannot be in the past', 400);
  }

  const availability = await checkAvailability(
    {
      ...payload,
      branch: branchId,
      scheduledStartAt: startAt.toISOString(),
      scheduledEndAt: endAt.toISOString(),
      rentalType,
    },
    actor,
  );

  if (!availability.available) {
    const blocked = (availability.products || []).filter((p) => !p.isAvailable);
    const detail = [
      ...new Set(
        blocked.map(
          (p) =>
            p.error ||
            `product ${p.productId} (${p.availableCount ?? 0} available, ${p.requested ?? 1} needed)`,
        ),
      ),
    ].join('; ');
    throw availabilityConflictError(
      detail
        ? `One or more products are not available: ${detail}`
        : 'One or more products are not available for the selected dates',
      availability,
    );
  }

  const lines = await buildBookingLines({
    branchId,
    comboId: payload.combo,
    items: payload.items || [],
    comboItems: payload.comboItems || null,
    comboUnits: payload.comboUnits || [],
    scheduledStartAt: startAt,
    scheduledEndAt: endAt,
    rateType: payload.rateType || 'daily',
  });

  await assertSerialInventoryForLines(lines, branchId, {
    requireSerialAssignment: rentalType === RENTAL_TYPE.DIRECT,
  });

  const durationDays = computeDurationDays(startAt, endAt);
  const orgGst = (await getOrganizationSettings()).gst;
  const lineTaxRate = rentalLineTaxRate();
  const invoiceGstRate = payload.taxRate ?? defaultInvoiceGstRate(orgGst);
  // Direct rentals always lock + activate inventory (there is no "unlocked" direct rental —
  // skipping it would leave the job stuck in draft). Only prebooks may defer reservation.
  const reserveNow =
    payload.status !== RENTAL_STATUS.DRAFT &&
    (rentalType === RENTAL_TYPE.DIRECT || payload.reserve !== false);

  return runWithTransaction(async (session) => {
    const rentalNumber = await generateRentalNumber(branch.code);
    const lineDocs = [];

    const rental = await Rental.create(
      [
        {
          rentalNumber,
          branch: branchId,
          customer: customer._id,
          guarantor: payload.guarantor || null,
          combo: payload.combo || null,
          handledBy: actor._id,
          status: RENTAL_STATUS.DRAFT,
          rentalType,
          scheduledStartAt: startAt,
          scheduledEndAt: endAt,
          pickupAddress: payload.pickupAddress?.trim(),
          returnAddress: payload.returnAddress?.trim(),
          taxRate: invoiceGstRate,
          notes: payload.notes?.trim(),
          createdBy: actor._id,
        },
      ],
      { session },
    );

    const rentalDoc = rental[0];
    const items = await createLineItems({
      rental: rentalDoc,
      lines,
      durationDays,
      taxRate: lineTaxRate,
      session,
    });

    rentalDoc.amounts = aggregateRentalAmounts(items, {
      taxRate: lineTaxRate,
      deposit: Math.max(0, Number(payload.deposit) || 0),
    });
    if (rentalDoc.amounts.deposit > rentalDoc.amounts.total) {
      throw new AppError('Advance amount cannot exceed rental total', 400);
    }
    await rentalDoc.save({ session });

    if (reserveNow) {
      await reserveRentalInternal(rentalDoc, items, {
        ttlMinutes: payload.reservationTtlMinutes,
        session,
      });

      if (rentalType === RENTAL_TYPE.DIRECT) {
        const issuedItems = await RentalItem.find({ rental: rentalDoc._id }).session(session);
        await activateDirectRentalInternal(rentalDoc, issuedItems, actor, session);
      }
    }

    await rentalDoc.populate(RENTAL_POPULATE);
    const freshItems = await RentalItem.find({ rental: rentalDoc._id })
      .session(session)
      .populate(ITEM_POPULATE);

    return {
      rental: rentalDoc.toPublicJSON(),
      items: freshItems.map((i) => i.toPublicJSON()),
    };
  });
};

const reserveRentalInternal = async (rental, items, { ttlMinutes, session } = {}) => {
  assertRentalTransition(rental.status, RENTAL_STATUS.RESERVED);

  const deferUnitAssignment = rental.rentalType === RENTAL_TYPE.PREBOOK;

  await allocateUnitsForRental({
    rental,
    items,
    session,
    deferUnitAssignment,
  });

  const ttl = ttlMinutes ?? DEFAULT_RESERVATION_TTL_MINUTES;
  rental.status = RENTAL_STATUS.RESERVED;
  if (rental.rentalType !== RENTAL_TYPE.DIRECT) {
    rental.reservationExpiresAt = new Date(Date.now() + ttl * 60 * 1000);
  }
  rental.updatedBy = rental.updatedBy;
  await rental.save(session ? { session } : {});
};

/** Direct rentals: serials assigned at booking → units go out on rent immediately (no pickup step). */
const activateDirectRentalInternal = async (rental, items, actor, session = null) => {
  if (rental.rentalType !== RENTAL_TYPE.DIRECT) return;

  const opts = session ? { session } : {};
  const lineItems = items?.length
    ? items
    : await RentalItem.find({ rental: rental._id }).session(session || null);

  const missingSerial = lineItems.filter((i) => !i.productUnit);
  if (missingSerial.length) {
    throw new AppError(
      'Direct rental requires a serial number on each line before it can go active',
      400,
    );
  }

  await pickupRentalUnits({ rental, items: lineItems, session });
  assertRentalTransition(rental.status, RENTAL_STATUS.ACTIVE);
  rental.status = RENTAL_STATUS.ACTIVE;
  rental.actualStartAt = new Date();
  rental.reservationExpiresAt = undefined;
  rental.updatedBy = actor._id;
  await rental.save(opts);
};

export const reserveRental = async (id, actor, { ttlMinutes } = {}) => {
  const rental = await loadRentalForActor(id, actor);

  if (![RENTAL_STATUS.DRAFT, RENTAL_STATUS.RESERVED].includes(rental.status)) {
    throw new AppError('Only draft or reserved rentals can be re-reserved', 400);
  }

  const items = await loadRentalItems(rental._id);

  const availability = await checkAvailability(
    {
      branch: rental.branch._id || rental.branch,
      rentalType: rental.rentalType,
      scheduledStartAt: rental.scheduledStartAt,
      scheduledEndAt: rental.scheduledEndAt,
      // Use already-saved lines (includes adjusted combo + extras). Do not pass combo
      // or buildBookingLines would expand the full combo again and duplicate items.
      items: items.map((i) => ({
        product: i.product._id || i.product,
        quantity: i.quantity,
        productUnit: i.productUnit?._id || i.productUnit,
        rateType: i.rateType,
        unitRate: i.unitRate,
      })),
      excludeRentalId: rental._id,
    },
    actor,
  );

  if (!availability.available) {
    throw availabilityConflictError('Products no longer available for this window', availability);
  }

  return runWithTransaction(async (session) => {
    if (rental.status === RENTAL_STATUS.RESERVED) {
      await releaseRentalUnits({ rental, items, session });
      for (const i of items) {
        i.status = RENTAL_ITEM_STATUS.PENDING;
        i.productUnit = null;
        await i.save({ session });
      }
      rental.status = RENTAL_STATUS.DRAFT;
      await rental.save({ session });
    }

    const activeItems = await RentalItem.find({ rental: rental._id }).session(session);
    await reserveRentalInternal(rental, activeItems, {
      ttlMinutes,
      session,
    });

    if (rental.rentalType === RENTAL_TYPE.DIRECT) {
      const issuedItems = await RentalItem.find({ rental: rental._id }).session(session);
      await activateDirectRentalInternal(rental, issuedItems, actor, session);
    }

    await rental.populate(RENTAL_POPULATE);
    const freshItems = await RentalItem.find({ rental: rental._id })
      .session(session)
      .populate(ITEM_POPULATE);

    return {
      rental: rental.toPublicJSON(),
      items: freshItems.map((i) => i.toPublicJSON()),
    };
  });
};

export const pickupRental = async (id, actor, payload = {}) => {
  const rental = await loadRentalForActor(id, actor);

  if (rental.rentalType === RENTAL_TYPE.DIRECT) {
    throw new AppError(
      'Pickup is only for prebookings. Direct rentals are activated when the booking is created.',
      400,
    );
  }

  // Overdue after return date (gear already out) cannot be "picked up" again.
  if (
    rental.status === RENTAL_STATUS.OVERDUE &&
    (rental.actualStartAt || rental.pickedUpAt)
  ) {
    throw new AppError(
      'This rental is already out. Use the return flow instead.',
      400,
    );
  }

  assertRentalTransition(rental.status, RENTAL_STATUS.PICKED_UP);

  const items = await loadRentalItems(rental._id);
  return runWithTransaction(async (session) => {
    if (
      items.some((i) => !rentalItemHasUnit(i)) ||
      (payload.unitAssignments || []).length
    ) {
      await assignUnitsAtPickup({
        rental,
        items,
        unitAssignments: payload.unitAssignments || [],
        session,
      });
    }

    const itemsForPickup = await RentalItem.find({ rental: rental._id }).session(session);
    await pickupRentalUnits({ rental, items: itemsForPickup, session });

    rental.status = RENTAL_STATUS.PICKED_UP;
    rental.pickedUpAt = new Date();
    rental.pickedUpBy = actor._id;
    rental.actualStartAt = payload.actualStartAt
      ? new Date(payload.actualStartAt)
      : new Date();
    rental.reservationExpiresAt = null;
    rental.updatedBy = actor._id;
    await rental.save({ session });

    if (payload.activate !== false) {
      assertRentalTransition(RENTAL_STATUS.PICKED_UP, RENTAL_STATUS.ACTIVE);
      rental.status = RENTAL_STATUS.ACTIVE;
      await rental.save({ session });
    }

    await rental.populate(RENTAL_POPULATE);
    const freshItems = await RentalItem.find({ rental: rental._id })
      .session(session)
      .populate(ITEM_POPULATE);

    return {
      rental: rental.toPublicJSON(),
      items: freshItems.map((i) => i.toPublicJSON()),
    };
  });
};

export const activateRental = async (id, actor) => {
  const rental = await loadRentalForActor(id, actor);
  assertRentalTransition(rental.status, RENTAL_STATUS.ACTIVE);

  rental.status = RENTAL_STATUS.ACTIVE;
  if (!rental.actualStartAt) rental.actualStartAt = new Date();
  rental.updatedBy = actor._id;
  await rental.save();
  await rental.populate(RENTAL_POPULATE);

  const items = await loadRentalItems(rental._id);
  return {
    rental: rental.toPublicJSON(),
    items: items.map((i) => i.toPublicJSON()),
  };
};

export const returnRental = async (id, actor, payload = {}) => {
  const rental = await loadRentalForActor(id, actor);
  const verifiedByScan = payload.verifiedByScan === true || payload.verifiedByScan === 'true';
  const returnNotes = String(payload.notes || payload.returnNotes || '').trim()
    || (verifiedByScan ? 'Verified by QR scan' : '');
  if (!verifiedByScan && returnNotes.length < 3) {
    throw new AppError('Return notes are required for manual verification', 400);
  }

  const allowedFrom = [
    RENTAL_STATUS.PICKED_UP,
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.MAINTENANCE,
    RENTAL_STATUS.PARTIALLY_RETURNED,
  ];

  if (!allowedFrom.includes(rental.status)) {
    throw new AppError(`Cannot return rental in status: ${rental.status}`, 400);
  }

  const allItems = await loadRentalItems(rental._id);
  const returnIds = payload.returnedItemIds?.length
    ? payload.returnedItemIds.map(String)
    : null;

  const itemsToReturn = returnIds
    ? allItems.filter((i) => returnIds.includes(i._id.toString()))
  : allItems;

  if (!itemsToReturn.length) {
    throw new AppError('No matching line items to return', 400);
  }

  const alreadyReturned = itemsToReturn.filter(
    (i) => i.status === RENTAL_ITEM_STATUS.RETURNED,
  );
  if (alreadyReturned.length) {
    throw new AppError('One or more items are already returned', 409);
  }

  return runWithTransaction(async (session) => {
    const maintenanceUnitIds = new Set(
      (payload.maintenanceUnitIds || []).map(String),
    );

    for (const item of itemsToReturn) {
      const sendMaint =
        Boolean(payload.sendUnitsToMaintenance) ||
        (item.productUnit &&
          maintenanceUnitIds.has(item.productUnit._id?.toString() || item.productUnit.toString()));

      await returnRentalUnits({
        rental,
        items: [item],
        sendToMaintenance: sendMaint,
        session,
      });
    }

    const freshItems = await RentalItem.find({ rental: rental._id })
      .session(session)
      .populate(ITEM_POPULATE);

    const outstanding = freshItems.filter(
      (i) =>
        [RENTAL_ITEM_STATUS.ISSUED, RENTAL_ITEM_STATUS.RESERVED].includes(i.status),
    );

    if (outstanding.length > 0) {
      rental.status = RENTAL_STATUS.PARTIALLY_RETURNED;
    } else {
      rental.status = RENTAL_STATUS.RETURNED;
      rental.returnedAt = new Date();
      rental.returnedBy = actor._id;
      rental.returnNotes = returnNotes;
      rental.actualEndAt = payload.actualEndAt
        ? new Date(payload.actualEndAt)
        : new Date();

      const branchDoc = await Branch.findById(branchRefIdString(rental.branch))
        .select('settings.defaultRentalGraceHours')
        .lean();
      const lateFee = computeLateFee({
        items: freshItems,
        scheduledEndAt: rental.scheduledEndAt,
        graceHours: branchDoc?.settings?.defaultRentalGraceHours ?? 0,
      });
      if (lateFee > 0) {
        rental.amounts = { ...rental.amounts, lateFee };
      }
    }

    if (payload.damageFee != null) {
      rental.amounts = {
        ...rental.amounts,
        damageFee: Math.max(0, Number(payload.damageFee) || 0),
      };
    }
    rental.amounts = {
      ...rental.amounts,
      balanceDue: computeRentalBalanceDue(rental.amounts),
    };

    rental.returnNotes = returnNotes;
    rental.returnedBy = actor._id;
    rental.updatedBy = actor._id;
    await rental.save({ session });

    await rental.populate(RENTAL_POPULATE);

    return {
      rental: rental.toPublicJSON(),
      items: freshItems.map((i) => i.toPublicJSON()),
      partial: outstanding.length > 0,
    };
  });
};

export const enterRentalMaintenance = async (id, actor, payload = {}) => {
  const rental = await loadRentalForActor(id, actor);
  assertRentalTransition(rental.status, RENTAL_STATUS.MAINTENANCE);

  rental.status = RENTAL_STATUS.MAINTENANCE;
  rental.maintenanceStartedAt = new Date();
  rental.internalNotes = payload.notes || rental.internalNotes;
  rental.updatedBy = actor._id;
  await rental.save();
  await rental.populate(RENTAL_POPULATE);

  const items = await loadRentalItems(rental._id);
  return {
    rental: rental.toPublicJSON(),
    items: items.map((i) => i.toPublicJSON()),
  };
};

export const cancelRental = async (id, actor, reason) => {
  const rental = await loadRentalForActor(id, actor);

  if (rental.rentalType !== RENTAL_TYPE.PREBOOK) {
    throw new AppError('Only pre-bookings can be cancelled from the booking workflow', 400);
  }

  const cancellableBeforePickup = [
    RENTAL_STATUS.DRAFT,
    RENTAL_STATUS.RESERVED,
    RENTAL_STATUS.CONFIRMED,
    RENTAL_STATUS.OVERDUE,
  ];
  if (!cancellableBeforePickup.includes(rental.status)) {
    throw new AppError('Pre-booking can only be cancelled before pickup', 400);
  }
  if (
    rental.status === RENTAL_STATUS.OVERDUE &&
    (rental.actualStartAt || rental.pickedUpAt)
  ) {
    throw new AppError('Pre-booking can only be cancelled before pickup', 400);
  }

  if ([RENTAL_STATUS.RETURNED, RENTAL_STATUS.CLOSED, RENTAL_STATUS.CANCELLED].includes(rental.status)) {
    throw new AppError('Rental cannot be cancelled', 400);
  }

  const items = await loadRentalItems(rental._id);

  const result = await runWithTransaction(async (session) => {
    if (RENTAL_BLOCKING_STATUSES.includes(rental.status)) {
      await releaseRentalUnits({ rental, items, session });
    }

    for (const item of items) {
      item.status = RENTAL_ITEM_STATUS.CANCELLED;
      await item.save(session ? { session } : {});
    }

    rental.status = RENTAL_STATUS.CANCELLED;
    rental.cancelledAt = new Date();
    rental.cancelReason = reason?.trim();
    rental.updatedBy = actor._id;
    await rental.save({ session });

    await rental.populate(RENTAL_POPULATE);
    return {
      rental: rental.toPublicJSON(),
      items: items.map((i) => i.toPublicJSON()),
    };
  });

  await recalculateCustomerRisk(rental.customer?._id || rental.customer, actor);

  return result;
};

export const closeRental = async (id, actor) => {
  const rental = await loadRentalForActor(id, actor);
  assertRentalTransition(rental.status, RENTAL_STATUS.CLOSED);

  rental.status = RENTAL_STATUS.CLOSED;
  rental.updatedBy = actor._id;
  await rental.save();
  await rental.populate(RENTAL_POPULATE);

  const items = await loadRentalItems(rental._id);
  return {
    rental: rental.toPublicJSON(),
    items: items.map((i) => i.toPublicJSON()),
  };
};

export const extendRental = async (id, actor, payload = {}) => {
  const rental = await loadRentalForActor(id, actor);
  const allowed = [
    RENTAL_STATUS.PICKED_UP,
    RENTAL_STATUS.ACTIVE,
    RENTAL_STATUS.OVERDUE,
    RENTAL_STATUS.PARTIALLY_RETURNED,
  ];
  if (!allowed.includes(rental.status)) {
    throw new AppError('Only out-on-rent jobs can be extended', 400);
  }
  if (!rental.pickedUpAt && !rental.actualStartAt) {
    throw new AppError('Cannot extend a booking that has not been picked up', 400);
  }

  const newEnd = new Date(payload.scheduledEndAt);
  if (Number.isNaN(newEnd.getTime())) {
    throw new AppError('Invalid scheduledEndAt', 400);
  }
  if (newEnd <= new Date(rental.scheduledEndAt)) {
    throw new AppError('New end date must be after the current end date', 400);
  }

  const items = await loadRentalItems(rental._id);
  const openItems = items.filter(
    (i) =>
      ![RENTAL_ITEM_STATUS.RETURNED, RENTAL_ITEM_STATUS.CANCELLED].includes(i.status),
  );

  const availability = await checkBookingAvailability({
    branchId: rental.branch,
    startAt: rental.scheduledStartAt,
    endAt: newEnd,
    combo: null,
    lines: openItems.map((i) => ({
      product: i.product?._id || i.product,
      productUnit: i.productUnit?._id || i.productUnit,
      quantity: i.quantity,
    })),
    excludeRentalId: rental._id,
  });

  if (!availability.available) {
    const blocked = (availability.products || []).filter((p) => !p.isAvailable);
    throw availabilityConflictError(
      [...new Set(blocked.map((p) => p.error).filter(Boolean))].join('; ') ||
        'Inventory is not available through the new end date',
      availability,
    );
  }

  const durationDays = computeDurationDays(rental.scheduledStartAt, newEnd);
  const taxRate = rentalLineTaxRate();
  const prev = rental.amounts || {};

  for (const item of openItems) {
    const amounts = computeLineAmounts({
      unitRate: item.unitRate,
      quantity: item.quantity,
      durationDays,
      rateType: item.rateType,
      lineDiscount: item.lineDiscount || 0,
      taxRate,
    });
    item.durationDays = durationDays;
    Object.assign(item, amounts);
    await item.save();
  }

  const aggregated = aggregateRentalAmounts(items, {
    taxRate,
    deposit: prev.deposit || 0,
  });
  const lateFee = prev.lateFee || 0;
  const damageFee = prev.damageFee || 0;
  const amountPaid = prev.amountPaid || 0;
  rental.amounts = {
    ...aggregated,
    lateFee,
    damageFee,
    amountPaid,
    deposit: prev.deposit || 0,
    balanceDue: Math.max(
      0,
      aggregated.total + lateFee + damageFee - (prev.deposit || 0) - amountPaid,
    ),
  };
  rental.scheduledEndAt = newEnd;
  rental.extendedAt = new Date();
  rental.extendedBy = actor._id;
  rental.updatedBy = actor._id;
  if (rental.status === RENTAL_STATUS.OVERDUE && newEnd > new Date()) {
    rental.status = RENTAL_STATUS.ACTIVE;
  }
  await rental.save();
  await rental.populate(RENTAL_POPULATE);
  const fresh = await loadRentalItems(rental._id);
  return {
    rental: rental.toPublicJSON(),
    items: fresh.map((i) => i.toPublicJSON()),
  };
};

export const replacePickupItems = async (id, actor, payload = {}) => {
  const rental = await loadRentalForActor(id, actor);
  if (rental.rentalType !== RENTAL_TYPE.PREBOOK) {
    throw new AppError('Product changes at pickup are only for prebook jobs', 400);
  }
  if (rental.pickedUpAt || rental.actualStartAt) {
    throw new AppError('Cannot change products after pickup', 400);
  }
  const allowed = [RENTAL_STATUS.RESERVED, RENTAL_STATUS.CONFIRMED, RENTAL_STATUS.OVERDUE];
  if (!allowed.includes(rental.status)) {
    throw new AppError(`Cannot change products in status ${rental.status}`, 400);
  }

  const incoming = Array.isArray(payload.items) ? payload.items : [];
  if (!incoming.length) throw new AppError('At least one product is required', 400);

  const lines = incoming.map((row) => ({
    product: row.product,
    productUnit: row.productUnit || null,
    quantity: Math.max(1, Number(row.quantity) || 1),
    rateType: row.rateType || 'daily',
  }));

  const availability = await checkAvailability(
    {
      branch: rental.branch,
      rentalType: RENTAL_TYPE.PREBOOK,
      scheduledStartAt: rental.scheduledStartAt,
      scheduledEndAt: rental.scheduledEndAt,
      items: lines,
      excludeRentalId: rental._id.toString(),
    },
    actor,
  );
  if (!availability.available) {
    const blocked = (availability.products || []).filter((p) => !p.isAvailable);
    throw availabilityConflictError(
      [...new Set(blocked.map((p) => p.error).filter(Boolean))].join('; ') ||
        'One or more products are not available',
      availability,
    );
  }

  return runWithTransaction(async (session) => {
    const existing = await RentalItem.find({ rental: rental._id }).session(session);
    await releaseRentalUnits({ rental, items: existing, session });
    await RentalItem.deleteMany({ rental: rental._id }).session(session);

    const durationDays = computeDurationDays(rental.scheduledStartAt, rental.scheduledEndAt);
    const taxRate = rentalLineTaxRate();
    const created = await createLineItems({
      rental,
      lines,
      durationDays,
      taxRate,
      session,
    });

    await allocateUnitsForRental({
      rental,
      items: created,
      session,
      deferUnitAssignment: true,
    });

    const prev = rental.amounts || {};
    const aggregated = aggregateRentalAmounts(created, {
      taxRate,
      deposit: prev.deposit || 0,
    });
    rental.amounts = {
      ...aggregated,
      lateFee: prev.lateFee || 0,
      damageFee: prev.damageFee || 0,
      amountPaid: prev.amountPaid || 0,
      deposit: prev.deposit || 0,
      balanceDue: Math.max(
        0,
        aggregated.total +
          (prev.lateFee || 0) +
          (prev.damageFee || 0) -
          (prev.deposit || 0) -
          (prev.amountPaid || 0),
      ),
    };
    rental.updatedBy = actor._id;
    await rental.save({ session });
    await rental.populate(RENTAL_POPULATE);
    const fresh = await RentalItem.find({ rental: rental._id })
      .session(session)
      .populate(ITEM_POPULATE);
    return {
      rental: rental.toPublicJSON(),
      items: fresh.map((i) => i.toPublicJSON()),
    };
  });
};

export const updateRental = async (id, payload, actor) => {
  const rental = await loadRentalForActor(id, actor);

  if (rental.status !== RENTAL_STATUS.DRAFT) {
    throw new AppError('Only draft rentals can be updated', 400);
  }

  if (payload.scheduledStartAt) rental.scheduledStartAt = new Date(payload.scheduledStartAt);
  if (payload.scheduledEndAt) rental.scheduledEndAt = new Date(payload.scheduledEndAt);
  if (payload.notes !== undefined) rental.notes = payload.notes?.trim();
  if (payload.pickupAddress !== undefined) rental.pickupAddress = payload.pickupAddress?.trim();
  if (payload.returnAddress !== undefined) rental.returnAddress = payload.returnAddress?.trim();
  if (payload.guarantor !== undefined) rental.guarantor = payload.guarantor;

  rental.updatedBy = actor._id;
  await rental.save();
  await rental.populate(RENTAL_POPULATE);

  return getRentalById(rental._id, actor);
};
