/**
 * Wipe rental/invoice operational data and seed a minimal global catalog:
 * 3 categories, 10 products (1 serial unit each).
 *
 * Keeps: users, branches, customers.
 *
 * Usage: node scripts/reset-catalog.js
 *        node scripts/reset-catalog.js --dry-run
 */
import dotenv from 'dotenv';
import connectDB from '../config/db.js';
import Category from '../models/Category.js';
import Product from '../models/Product.js';
import ProductUnit from '../models/ProductUnit.js';
import ProductHistory from '../models/ProductHistory.js';
import Combo from '../models/Combo.js';
import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import RentalTimeline from '../models/RentalTimeline.js';
import Invoice from '../models/Invoice.js';
import Payment from '../models/Payment.js';
import Maintenance from '../models/Maintenance.js';
import Guarantor from '../models/Guarantor.js';
import User from '../models/User.js';
import {
  CATEGORY_STATUS,
  INVENTORY_SCOPE,
  PRODUCT_STATUS,
  PRODUCT_TYPE,
  PRODUCT_UNIT_STATUS,
  ROLES,
} from '../models/constants/enums.js';
import { ensureCommonInventoryBranch } from '../services/branchService.js';
import { assignUnitQrPayload } from '../utils/qrcode.js';
import { syncProductUnitCounts } from '../utils/productInventory.js';

dotenv.config();

const dryRun = process.argv.includes('--dry-run');

const CATALOG = [
  {
    category: { name: 'Cameras', slug: 'cameras', sortOrder: 1 },
    products: [
      {
        name: 'Sony FX3',
        brand: 'Sony',
        model: 'FX3',
        sku: 'CAM-FX3',
        dailyRate: 3500,
        serial: 'STLR-CAM-001',
      },
      {
        name: 'Sony A7S III',
        brand: 'Sony',
        model: 'A7S III',
        sku: 'CAM-A7S3',
        dailyRate: 2800,
        serial: 'STLR-CAM-002',
      },
      {
        name: 'Canon EOS R5',
        brand: 'Canon',
        model: 'EOS R5',
        sku: 'CAM-R5',
        dailyRate: 3200,
        serial: 'STLR-CAM-003',
      },
      {
        name: 'Blackmagic Pocket 6K',
        brand: 'Blackmagic',
        model: 'Pocket 6K',
        sku: 'CAM-BM6K',
        dailyRate: 2500,
        serial: 'STLR-CAM-004',
      },
    ],
  },
  {
    category: { name: 'Lenses', slug: 'lenses', sortOrder: 2 },
    products: [
      {
        name: 'Sony FE 24-70mm f/2.8 GM II',
        brand: 'Sony',
        model: 'FE 24-70 GM II',
        sku: 'LNS-2470GM2',
        dailyRate: 1200,
        serial: 'STLR-LNS-001',
      },
      {
        name: 'Sony FE 70-200mm f/2.8 GM OSS II',
        brand: 'Sony',
        model: 'FE 70-200 GM II',
        sku: 'LNS-70200GM2',
        dailyRate: 1500,
        serial: 'STLR-LNS-002',
      },
      {
        name: 'Sigma 18-35mm f/1.8',
        brand: 'Sigma',
        model: '18-35mm f/1.8',
        sku: 'LNS-SIG1835',
        dailyRate: 800,
        serial: 'STLR-LNS-003',
      },
    ],
  },
  {
    category: { name: 'Lighting & Audio', slug: 'lighting-audio', sortOrder: 3 },
    products: [
      {
        name: 'Aputure 600d Pro',
        brand: 'Aputure',
        model: '600d Pro',
        sku: 'LGT-600D',
        dailyRate: 1800,
        serial: 'STLR-LGT-001',
      },
      {
        name: 'Godox SL-60W',
        brand: 'Godox',
        model: 'SL-60W',
        sku: 'LGT-SL60',
        dailyRate: 400,
        serial: 'STLR-LGT-002',
      },
      {
        name: 'Rode Wireless GO II',
        brand: 'Rode',
        model: 'Wireless GO II',
        sku: 'AUD-WGO2',
        dailyRate: 500,
        serial: 'STLR-AUD-001',
      },
    ],
  },
];

async function deleteAll(Model, label) {
  if (dryRun) {
    const count = await Model.countDocuments();
    console.log(`  [dry-run] would delete ${count} ${label}`);
    return count;
  }
  const result = await Model.deleteMany({});
  console.log(`  Deleted ${result.deletedCount} ${label}`);
  return result.deletedCount;
}

async function main() {
  await connectDB();

  const actor =
    (await User.findOne({ role: ROLES.SUPER_ADMIN, status: 'active' })) ||
    (await User.findOne({ role: ROLES.SUPER_ADMIN }));

  console.log(dryRun ? '[reset-catalog] DRY RUN' : '[reset-catalog] Clearing operational data…');

  await deleteAll(Payment, 'payments');
  await deleteAll(Invoice, 'invoices');
  await deleteAll(RentalTimeline, 'rental timeline entries');
  await deleteAll(RentalItem, 'rental items');
  await deleteAll(Rental, 'rentals');
  await deleteAll(Maintenance, 'maintenance records');
  await deleteAll(Guarantor, 'guarantors');
  await deleteAll(Combo, 'combos');

  console.log('[reset-catalog] Clearing catalog…');
  await deleteAll(ProductHistory, 'product history');
  await deleteAll(ProductUnit, 'product units');
  await deleteAll(Product, 'products');
  await deleteAll(Category, 'categories');

  if (dryRun) {
    console.log('[reset-catalog] Dry run complete — no seed written.');
    process.exit(0);
  }

  const branch = await ensureCommonInventoryBranch(actor?._id);
  console.log(`[reset-catalog] Seeding catalog on branch ${branch.code}…`);

  let categoryCount = 0;
  let productCount = 0;
  let unitCount = 0;

  for (const group of CATALOG) {
    const category = await Category.create({
      name: group.category.name,
      slug: group.category.slug,
      status: CATEGORY_STATUS.ACTIVE,
      sortOrder: group.category.sortOrder,
      createdBy: actor?._id,
    });
    categoryCount += 1;

    for (const item of group.products) {
      const product = await Product.create({
        name: item.name,
        sku: item.sku,
        branch: branch._id,
        inventoryScope: INVENTORY_SCOPE.COMMON,
        category: category._id,
        type: PRODUCT_TYPE.RENTAL,
        status: PRODUCT_STATUS.ACTIVE,
        trackUnits: true,
        pricing: {
          individual: { dailyRate: item.dailyRate },
        },
        specs: {
          brand: item.brand,
          model: item.model,
          serializable: true,
        },
        createdBy: actor?._id,
        updatedBy: actor?._id,
      });
      productCount += 1;

      const unit = await ProductUnit.create({
        product: product._id,
        branch: branch._id,
        serialNumber: item.serial,
        assetTag: item.serial,
        status: PRODUCT_UNIT_STATUS.AVAILABLE,
        createdBy: actor?._id,
      });

      await assignUnitQrPayload(unit, item.serial, { assetTag: item.serial });
      await syncProductUnitCounts(product._id);
      unitCount += 1;
    }
  }

  console.log('[reset-catalog] Done.');
  console.log(`  Categories: ${categoryCount}`);
  console.log(`  Products:   ${productCount}`);
  console.log(`  Units:      ${unitCount}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[reset-catalog] Failed:', err.message);
  process.exit(1);
});
