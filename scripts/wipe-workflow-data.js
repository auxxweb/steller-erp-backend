/**
 * Wipe all catalog + rental workflow data:
 * categories, products, product units/history, combos,
 * rentals, rental items/timelines, invoices, payments,
 * maintenance tickets, guarantors, and related notifications/audit logs.
 *
 * Keeps: users, branches, customers (outstanding balance reset to 0),
 * attendance, leaves, shifts.
 *
 * Usage: node scripts/wipe-workflow-data.js --dry-run   (preview counts)
 *        node scripts/wipe-workflow-data.js --confirm   (actually delete)
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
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
import Customer from '../models/Customer.js';
import Notification from '../models/Notification.js';
import AuditLog from '../models/AuditLog.js';

dotenv.config();

const dryRun = process.argv.includes('--dry-run');
const confirmed = process.argv.includes('--confirm');

if (!dryRun && !confirmed) {
  console.log('Refusing to run without a flag.');
  console.log('  Preview: node scripts/wipe-workflow-data.js --dry-run');
  console.log('  Delete:  node scripts/wipe-workflow-data.js --confirm');
  process.exit(1);
}

const WORKFLOW_ENTITIES = [
  'Category',
  'Product',
  'ProductUnit',
  'Combo',
  'Rental',
  'RentalItem',
  'Invoice',
  'Payment',
  'Maintenance',
  'Guarantor',
];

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
      ? '[wipe-workflow-data] DRY RUN — nothing will be deleted'
      : '[wipe-workflow-data] Deleting workflow data…',
  );

  // Billing & payments
  await wipe(Payment, 'payments');
  await wipe(Invoice, 'invoices');

  // Rental workflow
  await wipe(RentalTimeline, 'rental timeline entries');
  await wipe(RentalItem, 'rental items');
  await wipe(Rental, 'rentals');
  await wipe(Maintenance, 'maintenance tickets');
  await wipe(Guarantor, 'guarantors');

  // Catalog
  await wipe(Combo, 'combos');
  await wipe(ProductHistory, 'product history entries');
  await wipe(ProductUnit, 'product units');
  await wipe(Product, 'products');
  await wipe(Category, 'categories');

  // Related noise referencing deleted entities
  await wipe(AuditLog, 'audit logs (workflow entities)', {
    entity: { $in: WORKFLOW_ENTITIES },
  });
  await wipe(Notification, 'notifications (workflow entities)', {
    $or: [
      { 'data.entity': { $in: WORKFLOW_ENTITIES } },
      { type: { $in: ['rental', 'payment', 'maintenance', 'inventory'] } },
    ],
  });

  // Customers are kept, but their invoice-derived balance must reset
  if (dryRun) {
    const count = await Customer.countDocuments({ outstandingBalance: { $gt: 0 } });
    console.log(`  [dry-run] would reset outstanding balance on ${count} customers`);
  } else {
    const result = await Customer.updateMany(
      { outstandingBalance: { $gt: 0 } },
      { $set: { outstandingBalance: 0 } },
    );
    console.log(`  Reset outstanding balance on ${result.modifiedCount} customers`);
  }

  console.log(
    dryRun
      ? '[wipe-workflow-data] Dry run complete.'
      : '[wipe-workflow-data] Done. Users, branches, customers, and HR data kept.',
  );
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('[wipe-workflow-data] Failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
