import Combo from '../models/Combo.js';
import Product from '../models/Product.js';
import Rental from '../models/Rental.js';
import { RENTAL_BLOCKING_STATUSES } from '../utils/rentalConstants.js';
import { COMBO_STATUS, PRODUCT_STATUS } from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { applyDatePeriodFilter } from '../utils/datePeriodFilters.js';
import { computeComboPricing, aggregateComboPricingFromItems } from '../utils/comboPricing.js';
import { validateComboAvailability } from '../utils/comboAvailability.js';
import { computeDurationDays } from '../utils/rentalPricing.js';
import { ensureCommonInventoryBranch } from './branchService.js';
import { toPublicJson } from '../utils/modelPublicJson.js';

const COMBO_POPULATE = [
  { path: 'branch', select: 'name code' },
  {
    path: 'items.product',
    select: 'name sku status pricing branch totalUnits availableUnits',
  },
];

const formatCombo = (doc) => toPublicJson(Combo, doc);

const resolveGlobalBranchId = async (actor) => {
  const branch = await ensureCommonInventoryBranch(actor._id);
  return branch._id;
};

const buildComboFilter = async (_actor, query = {}) => {
  const filter = {};

  if (query.status) filter.status = query.status;

  if (query.search?.trim()) {
    const term = query.search.trim();
    const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: regex }, { code: regex }, { description: regex }];
  }

  applyDatePeriodFilter(filter, query, 'createdAt');
  return filter;
};

const loadProductsForCombo = async (combo) => {
  const ids = combo.items.map((i) => i.product?._id || i.product);
  return Product.find({ _id: { $in: ids } });
};

const assertComboItemsValid = async (items, branchId) => {
  if (!items?.length) throw new AppError('Combo must include at least one product', 400);

  const productIds = items.map((i) => i.product);
  const products = await Product.find({ _id: { $in: productIds } });

  if (products.length !== productIds.length) {
    throw new AppError('One or more products not found', 404);
  }

  for (const product of products) {
    if (product.status !== PRODUCT_STATUS.ACTIVE) {
      throw new AppError(`Product ${product.name} is not active`, 400);
    }
  }
};

export const getComboStats = async (actor, query = {}) => {
  const filter = await buildComboFilter(actor, query);

  const [statusCounts, total] = await Promise.all([
    Combo.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Combo.countDocuments(filter),
  ]);

  const byStatus = Object.values(COMBO_STATUS).reduce((a, s) => ({ ...a, [s]: 0 }), {});
  statusCounts.forEach(({ _id, count }) => {
    if (_id) byStatus[_id] = count;
  });

  return { total, byStatus };
};

export const listCombos = async (query, actor) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
  const skip = (page - 1) * limit;
  const filter = await buildComboFilter(actor, query);

  const [combos, total] = await Promise.all([
    Combo.find(filter).populate(COMBO_POPULATE).sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Combo.countDocuments(filter),
  ]);

  return {
    combos: combos.map(formatCombo),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
};

export const getComboById = async (id, _actor) => {
  const combo = await Combo.findById(id).populate(COMBO_POPULATE);
  if (!combo) throw new AppError('Combo not found', 404);
  return combo;
};

export const calculateComboPrice = async (id, actor, query = {}) => {
  const combo = await getComboById(id, actor);
  const products = await loadProductsForCombo(combo);

  let durationDays = Number(query.durationDays) || 1;
  if (query.scheduledStartAt && query.scheduledEndAt) {
    durationDays = computeDurationDays(query.scheduledStartAt, query.scheduledEndAt);
  }

  const pricing = computeComboPricing({
    combo,
    products,
    durationDays,
    rateType: query.rateType || 'daily',
    taxRate: query.taxRate != null ? Number(query.taxRate) : 0,
  });

  return { combo: formatCombo(combo), pricing };
};

export const checkComboAvailability = async (id, actor, query = {}) => {
  const combo = await getComboById(id, actor);
  const branchId = combo.branch?._id || combo.branch;

  if (!query.scheduledStartAt || !query.scheduledEndAt) {
    throw new AppError('scheduledStartAt and scheduledEndAt are required', 400);
  }

  const availability = await validateComboAvailability({
    combo,
    startAt: new Date(query.scheduledStartAt),
    endAt: new Date(query.scheduledEndAt),
    excludeRentalId: query.excludeRentalId,
  });

  return { combo: formatCombo(combo), availability };
};

export const previewCombo = async (payload, _actor) => {
  const normalized = normalizeComboPayload(payload);
  const products = await Product.find({ _id: { $in: normalized.items.map((i) => i.product) } });

  const comboLike = {
    items: normalized.items,
    pricing: normalized.pricing || {},
  };

  let durationDays = Number(payload.durationDays) || 1;
  if (payload.scheduledStartAt && payload.scheduledEndAt) {
    durationDays = computeDurationDays(payload.scheduledStartAt, payload.scheduledEndAt);
  }

  const pricing = computeComboPricing({
    combo: comboLike,
    products,
    durationDays,
    rateType: payload.rateType || 'daily',
    taxRate: payload.taxRate != null ? Number(payload.taxRate) : 0,
  });

  let availability = null;
  if (payload.scheduledStartAt && payload.scheduledEndAt) {
    availability = await validateComboAvailability({
      combo: { ...comboLike, _id: null, items: payload.items },
      startAt: new Date(payload.scheduledStartAt),
      endAt: new Date(payload.scheduledEndAt),
    });
  }

  return { pricing, availability };
};

const mapComboItemPayload = (item) => ({
  product: item.product,
  quantity: item.quantity || 1,
  pricing: item.pricing || {},
});

const normalizeComboPayload = (payload) => {
  if (!payload.items?.length) return payload;
  const items = payload.items.map(mapComboItemPayload);
  return {
    ...payload,
    items,
    pricing: aggregateComboPricingFromItems(items),
  };
};

export const createCombo = async (payload, actor) => {
  const normalized = normalizeComboPayload(payload);
  const branchId = await resolveGlobalBranchId(actor);

  await assertComboItemsValid(normalized.items, branchId);

  const code = normalized.code?.trim().toUpperCase();
  const duplicate = await Combo.findOne({ code, branch: branchId });
  if (duplicate) throw new AppError('Combo code already exists', 409);

  const combo = await Combo.create({
    name: normalized.name.trim(),
    code,
    branch: branchId,
    description: normalized.description?.trim(),
    items: normalized.items,
    pricing: normalized.pricing || {},
    status: normalized.status || COMBO_STATUS.ACTIVE,
    image: normalized.image?.trim(),
    createdBy: actor._id,
  });

  await combo.populate(COMBO_POPULATE);
  return combo;
};

export const updateCombo = async (id, payload, actor) => {
  const combo = await getComboById(id, actor);
  const branchId = combo.branch?._id || combo.branch;
  const normalized = payload.items ? normalizeComboPayload(payload) : payload;

  if (normalized.items) {
    await assertComboItemsValid(normalized.items, branchId);
    combo.items = normalized.items;
    combo.pricing = normalized.pricing || aggregateComboPricingFromItems(normalized.items);
  }

  if (normalized.code) {
    const code = normalized.code.trim().toUpperCase();
    const dup = await Combo.findOne({ code, _id: { $ne: combo._id } });
    if (dup) throw new AppError('Combo code already in use', 409);
    combo.code = code;
  }

  if (normalized.name !== undefined) combo.name = normalized.name.trim();
  if (normalized.description !== undefined) combo.description = normalized.description?.trim();
  if (normalized.pricing !== undefined && !normalized.items) {
    combo.pricing = { ...combo.pricing, ...normalized.pricing };
  }
  if (normalized.status !== undefined) combo.status = normalized.status;
  if (normalized.image !== undefined) combo.image = normalized.image?.trim();
  combo.updatedBy = actor._id;

  await combo.save();
  await combo.populate(COMBO_POPULATE);
  return combo;
};

export const deleteCombo = async (id, actor) => {
  const combo = await getComboById(id, actor);

  const activeRentals = await Rental.countDocuments({
    combo: combo._id,
    status: { $in: RENTAL_BLOCKING_STATUSES },
  });

  if (activeRentals > 0) {
    combo.status = COMBO_STATUS.INACTIVE;
    await combo.save();
    return {
      combo: formatCombo(combo),
      softDeleted: true,
      message: 'Combo has active rentals and was marked inactive',
    };
  }

  await Combo.findByIdAndDelete(combo._id);
  return {
    combo: formatCombo(combo),
    softDeleted: false,
    message: 'Combo deleted successfully',
  };
};

/**
 * Used by rental engine — expand combo to priced line items.
 * @param itemOverrides — optional [{ product, quantity }] to keep/reduce combo products
 */
export const buildComboRentalLines = async ({
  comboId,
  branchId: _rentalBranchId,
  scheduledStartAt,
  scheduledEndAt,
  rateType = 'daily',
  itemOverrides = null,
}) => {
  const combo = await Combo.findById(comboId).populate({ path: 'branch', select: 'code' });
  if (!combo) throw new AppError('Combo not found', 404);
  if (combo.status !== COMBO_STATUS.ACTIVE) {
    throw new AppError('Combo is not active', 400);
  }

  const baseItems = (combo.items || []).map((entry) =>
    typeof entry.toObject === 'function' ? entry.toObject() : { ...entry },
  );

  let workingItems = baseItems;

  if (Array.isArray(itemOverrides)) {
    if (!itemOverrides.length) {
      return [];
    }

    const comboByProduct = new Map(
      baseItems.map((entry) => {
        const pid = entry.product?._id?.toString() || entry.product?.toString();
        return [pid, entry];
      }),
    );

    workingItems = [];
    for (const row of itemOverrides) {
      const pid = row.product?.toString?.() || String(row.product || '');
      const template = comboByProduct.get(pid);
      if (!template) {
        throw new AppError('One or more products are not part of this combo', 400);
      }
      const qty = Math.max(0, Number(row.quantity) || 0);
      if (qty < 1) continue;
      const maxQty = Math.max(1, Number(template.quantity) || 1);
      workingItems.push({
        ...template,
        quantity: Math.min(qty, maxQty),
      });
    }

    if (!workingItems.length) {
      return [];
    }
  }

  const products = await loadProductsForCombo({ ...combo.toObject(), items: workingItems });
  const durationDays = computeDurationDays(scheduledStartAt, scheduledEndAt);
  const pricing = computeComboPricing({
    combo: { ...combo.toObject(), items: workingItems },
    products,
    durationDays,
    rateType,
  });

  return pricing.lines.map((line) => ({
    product: line.productId,
    quantity: line.quantity,
    combo: combo._id,
    rateType,
    unitRate:
      line.quantity > 0 && pricing.durationMultiplier > 0
        ? line.lineSubtotal / (line.quantity * pricing.durationMultiplier)
        : line.unitRate,
    lineDiscount: 0,
    pricingSource: null,
  }));
};
