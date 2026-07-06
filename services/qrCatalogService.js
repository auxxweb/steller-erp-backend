import { ZipArchive } from 'archiver';
import { PassThrough } from 'stream';
import ProductUnit from '../models/ProductUnit.js';
import Category from '../models/Category.js';
import AppError from '../utils/AppError.js';
import { buildUnitQrPayload, generateQrLabelBuffer } from '../utils/qrcode.js';

const UNIT_POPULATE = [
  { path: 'product', select: 'name sku specs category', populate: { path: 'category', select: 'name slug' } },
  { path: 'branch', select: 'name code' },
];

const formatCatalogUnit = (doc) => {
  const json = doc.toPublicJSON();
  return {
    ...json,
    productName: doc.product?.name,
    categoryName: doc.product?.category?.name,
    assetId: doc.assetTag || doc.qrPayload,
  };
};

const buildListFilter = (query = {}) => {
  const filter = {};

  if (query.branch) filter.branch = query.branch;
  if (query.status) filter.status = query.status;

  if (query.search?.trim()) {
    const term = query.search.trim();
    const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { serialNumber: regex },
      { qrPayload: regex },
      { assetTag: regex },
    ];
  }

  return filter;
};

export const listCatalogUnits = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const skip = (page - 1) * limit;

  const filter = buildListFilter(query);

  if (query.category) {
    const categories = await Category.find({
      $or: [{ slug: query.category }, { _id: query.category }],
    }).select('_id');
    const categoryIds = categories.map((c) => c._id);
    const productFilter = { category: { $in: categoryIds } };
    const { default: Product } = await import('../models/Product.js');
    const products = await Product.find(productFilter).select('_id');
    filter.product = { $in: products.map((p) => p._id) };
  }

  const [units, total] = await Promise.all([
    ProductUnit.find(filter)
      .populate(UNIT_POPULATE)
      .sort({ qrPayload: 1, serialNumber: 1 })
      .skip(skip)
      .limit(limit),
    ProductUnit.countDocuments(filter),
  ]);

  return {
    units: units.map(formatCatalogUnit),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
};

export const getCatalogUnit = async (unitId) => {
  const unit = await ProductUnit.findById(unitId).populate(UNIT_POPULATE);
  if (!unit) throw new AppError('Product unit not found', 404);
  return formatCatalogUnit(unit);
};

const resolveQrPayload = (unit) => buildUnitQrPayload(unit);

const resolveZipPath = (unit, usedPaths) => {
  const category = sanitizeFilename(unit.product?.category?.name || 'Uncategorized');
  const product = sanitizeFilename(unit.product?.name || 'Unknown product');
  const label = sanitizeFilename(
    unit.serialNumber?.trim() || unit.assetTag?.trim() || String(unit._id),
  );

  let zipPath = `${category}/${product}/${label}.png`;
  let n = 1;
  while (usedPaths.has(zipPath)) {
    zipPath = `${category}/${product}/${label}-${n}.png`;
    n += 1;
  }
  usedPaths.add(zipPath);
  return zipPath;
};

export const getUnitQrImage = async (unitId) => {
  const unit = await ProductUnit.findById(unitId);
  if (!unit) throw new AppError('Product unit not found', 404);

  const payload = resolveQrPayload(unit);
  const label =
    unit.serialNumber?.trim() || unit.assetTag?.trim() || unit._id.toString();
  const buffer = await generateQrLabelBuffer(payload, label);
  const filename = `${sanitizeFilename(label)}.png`;

  return { buffer, filename, payload };
};

export const buildBulkQrZip = async (query = {}) => {
  const filter = buildListFilter(query);

  if (query.category) {
    const categories = await Category.find({
      $or: [{ slug: query.category }, { _id: query.category }],
    }).select('_id');
    const { default: Product } = await import('../models/Product.js');
    const products = await Product.find({ category: { $in: categories.map((c) => c._id) } }).select(
      '_id',
    );
    filter.product = { $in: products.map((p) => p._id) };
  }

  const units = await ProductUnit.find(filter)
    .populate({
      path: 'product',
      select: 'name sku category',
      populate: { path: 'category', select: 'name slug' },
    })
    .sort({ serialNumber: 1 });

  if (units.length === 0) {
    throw new AppError('No units match the selected filters', 404);
  }

  const maxUnits = Math.min(Number(query.max) || 5000, 5000);
  const sorted = [...units].sort((a, b) => {
    const catA = a.product?.category?.name || 'Uncategorized';
    const catB = b.product?.category?.name || 'Uncategorized';
    if (catA !== catB) return catA.localeCompare(catB);
    const prodA = a.product?.name || '';
    const prodB = b.product?.name || '';
    if (prodA !== prodB) return prodA.localeCompare(prodB);
    return String(a.serialNumber || '').localeCompare(String(b.serialNumber || ''));
  });
  const slice = sorted.slice(0, maxUnits);

  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const stream = new PassThrough();
    const chunks = [];

    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    archive.on('error', reject);

    archive.pipe(stream);

    (async () => {
      const usedPaths = new Set();
      const manifestUnits = [];

      for (const unit of slice) {
        const payload = resolveQrPayload(unit);
        const zipPath = resolveZipPath(unit, usedPaths);
        const label =
          unit.serialNumber?.trim() || unit.assetTag?.trim() || unit._id.toString();
        const buffer = await generateQrLabelBuffer(payload, label);
        archive.append(buffer, { name: zipPath });

        manifestUnits.push({
          path: zipPath,
          scanPayload: payload,
          unitId: unit._id.toString(),
          serialNumber: unit.serialNumber,
          assetTag: unit.assetTag,
          category: unit.product?.category?.name,
          product: unit.product?.name,
        });
      }

      archive.append(
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            count: manifestUnits.length,
            structure: 'category/product/{serial}.png',
            scanPayloadFormat: 'stellar://unit/{unitId}',
            units: manifestUnits,
          },
          null,
          2,
        ),
        { name: 'manifest.json' },
      );

      await archive.finalize();
    })().catch(reject);
  });
};

function sanitizeFilename(value) {
  return String(value)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 120);
}

export default {
  listCatalogUnits,
  getCatalogUnit,
  getUnitQrImage,
  buildBulkQrZip,
};
