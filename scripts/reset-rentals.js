/**
 * Fresh start for rentals only.
 *
 * Deletes: rentals, rental items/timelines, invoices, payments, maintenance tickets,
 *          rental/payment/maintenance notifications & related audit logs.
 *
 * Resets:  product units (reserved/rented/maintenance → available, clear currentRental),
 *          product available/total counts, customer outstanding balances & risk.
 *
 * NEVER deletes: products, product units, categories, combos, customers, guarantors,
 *                branches, users, shifts, attendance, leave, settings.
 *
 * Usage:
 *   node scripts/reset-rentals.js --dry-run
 *   node scripts/reset-rentals.js --confirm
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { PRODUCT_UNIT_STATUS } from '../models/constants/enums.js';
import Payment from '../models/Payment.js';
import Invoice from '../models/Invoice.js';
import RentalTimeline from '../models/RentalTimeline.js';
import RentalItem from '../models/RentalItem.js';
import Rental from '../models/Rental.js';
import Maintenance from '../models/Maintenance.js';
import ProductUnit from '../models/ProductUnit.js';
import Product from '../models/Product.js';
import Customer from '../models/Customer.js';
import Notification from '../models/Notification.js';
import AuditLog from '../models/AuditLog.js';
import { syncProductUnitCounts } from '../utils/productInventory.js';

dotenv.config();

const dryRun = process.argv.includes('--dry-run');
const confirmed = process.argv.includes('--confirm');

if (!dryRun && !confirmed) {
  console.log('Refusing to run without a flag.');
  console.log('  Preview: node scripts/reset-rentals.js --dry-run');
  console.log('  Delete:  node scripts/reset-rentals.js --confirm');
  process.exit(1);
}

async function wipe(Model, label, filter = {}) {
  if (dryRun) {
    const count = await Model.countDocuments(filter);
    console.log(`  [dry-run] would delete ${count} ${label}`);
    return count;
  }
  const result = await Model.deleteMany(filter);
  console.log(`  Deleted ${result.deletedCount} ${label}`);
  return result.deletedCount;
}

async function main() {
  await connectDB();
  console.log(
    dryRun
      ? '[reset-rentals] DRY RUN — nothing will be changed'
      : '[reset-rentals] Clearing rental / invoice data…',
  );
  console.log(
    '  Keeping: products, units, categories, combos, customers, branches, users, HR data',
  );

  // Billing tied to rentals
  await wipe(Payment, 'payments');
  await wipe(Invoice, 'invoices');

  // Rentals
  await wipe(RentalTimeline, 'rental timeline entries');
  await wipe(RentalItem, 'rental items');
  await wipe(Rental, 'rentals');
  await wipe(Maintenance, 'maintenance tickets');

  // Related in-app noise only (not all notifications / audit)
  await wipe(Notification, 'rental/payment/maintenance notifications', {
    type: { $in: ['rental', 'payment', 'maintenance'] },
  });
  await wipe(AuditLog, 'rental/invoice/payment audit logs', {
    $or: [
      { entity: { $in: ['rental', 'invoice', 'payment', 'maintenance'] } },
      { 'data.entity': { $in: ['rental', 'invoice', 'payment', 'maintenance'] } },
    ],
  });

  // Free inventory for booking again (do not revive retired/lost units)
  const unitFilter = {
    status: {
      $in: [
        PRODUCT_UNIT_STATUS.RESERVED,
        PRODUCT_UNIT_STATUS.RENTED,
        PRODUCT_UNIT_STATUS.MAINTENANCE,
      ],
    },
  };
  const unitWithRentalFilter = {
    $or: [unitFilter, { currentRental: { $ne: null } }],
  };

  if (dryRun) {
    const count = await ProductUnit.countDocuments(unitWithRentalFilter);
    console.log(`  [dry-run] would reset ${count} product units to available`);
  } else {
    const result = await ProductUnit.updateMany(unitWithRentalFilter, {
      $set: { status: PRODUCT_UNIT_STATUS.AVAILABLE },
      $unset: { currentRental: 1 },
    });
    console.log(`  Reset ${result.modifiedCount} product units to available`);
  }

  // Customer balances / risk from wiped invoices & rentals
  if (dryRun) {
    const balanceCount = await Customer.countDocuments({
      $or: [{ outstandingBalance: { $gt: 0 } }, { riskScore: { $ne: 50 } }],
    });
    console.log(`  [dry-run] would reset balance/risk on ${balanceCount} customers`);
  } else {
    const result = await Customer.updateMany(
      {},
      {
        $set: {
          outstandingBalance: 0,
          riskScore: 50,
          riskFactors: {},
        },
      },
    );
    console.log(`  Reset balance/risk on ${result.modifiedCount} customers (records kept)`);
  }

  // Recalculate product availability counts
  const products = await Product.find({}).select('_id').lean();
  if (dryRun) {
    console.log(`  [dry-run] would sync unit counts for ${products.length} products`);
  } else {
    for (const product of products) {
      await syncProductUnitCounts(product._id);
    }
    console.log(`  Synced unit counts for ${products.length} products`);
  }

  console.log(
    dryRun
      ? '[reset-rentals] Dry run complete.'
      : '[reset-rentals] Done. Rentals wiped; products, combos, and customers kept and available.',
  );
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('[reset-rentals] Failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
