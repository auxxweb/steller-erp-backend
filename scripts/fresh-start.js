/**
 * Reset the app to a clean operational state while keeping catalog + branches.
 *
 * Keeps: categories, products, product units (reset to available), branches,
 *        super_admin users, organization settings.
 *
 * Deletes: rentals, invoices, payments, customers, combos, maintenance,
 *          guarantors, product history, notifications, audit logs, attendance,
 *          leave requests, shifts, refresh tokens, and all non-super_admin users.
 *
 * Usage:
 *   node scripts/fresh-start.js --dry-run
 *   node scripts/fresh-start.js --confirm
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { ROLES, PRODUCT_UNIT_STATUS } from '../models/constants/enums.js';
import Payment from '../models/Payment.js';
import Invoice from '../models/Invoice.js';
import RentalTimeline from '../models/RentalTimeline.js';
import RentalItem from '../models/RentalItem.js';
import Rental from '../models/Rental.js';
import Maintenance from '../models/Maintenance.js';
import Guarantor from '../models/Guarantor.js';
import Customer from '../models/Customer.js';
import Combo from '../models/Combo.js';
import ProductHistory from '../models/ProductHistory.js';
import ProductUnit from '../models/ProductUnit.js';
import Product from '../models/Product.js';
import Notification from '../models/Notification.js';
import AuditLog from '../models/AuditLog.js';
import Attendance from '../models/Attendance.js';
import Leave from '../models/Leave.js';
import RefreshToken from '../models/RefreshToken.js';
import Shift from '../models/Shift.js';
import User from '../models/User.js';
import Branch from '../models/Branch.js';
import { syncProductUnitCounts } from '../utils/productInventory.js';

dotenv.config();

const dryRun = process.argv.includes('--dry-run');
const confirmed = process.argv.includes('--confirm');

if (!dryRun && !confirmed) {
  console.log('Refusing to run without a flag.');
  console.log('  Preview: node scripts/fresh-start.js --dry-run');
  console.log('  Delete:  node scripts/fresh-start.js --confirm');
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
      ? '[fresh-start] DRY RUN — nothing will be changed'
      : '[fresh-start] Resetting workflow and user data…',
  );

  const superAdmins = await User.find({ role: ROLES.SUPER_ADMIN }).select('_id email').lean();
  const superAdminIds = superAdmins.map((u) => u._id);
  console.log(`  Super admins kept: ${superAdmins.map((u) => u.email).join(', ') || '(none found!)'}`);

  // Billing
  await wipe(Payment, 'payments');
  await wipe(Invoice, 'invoices');

  // Rentals
  await wipe(RentalTimeline, 'rental timeline entries');
  await wipe(RentalItem, 'rental items');
  await wipe(Rental, 'rentals');
  await wipe(Maintenance, 'maintenance tickets');

  // Customers & bundles
  await wipe(Guarantor, 'guarantors');
  await wipe(Customer, 'customers');
  await wipe(Combo, 'combos');

  // Product workflow history (catalog itself is kept)
  await wipe(ProductHistory, 'product history entries');

  // App noise / HR / auth
  await wipe(Notification, 'notifications');
  await wipe(AuditLog, 'audit logs');
  await wipe(Attendance, 'attendance records');
  await wipe(Leave, 'leave requests');
  await wipe(RefreshToken, 'refresh tokens');
  await wipe(Shift, 'shifts');

  // Reset units so inventory is rentable again
  const unitFilter = {
    $or: [
      { status: { $ne: PRODUCT_UNIT_STATUS.AVAILABLE } },
      { currentRental: { $ne: null } },
    ],
  };
  if (dryRun) {
    const count = await ProductUnit.countDocuments(unitFilter);
    console.log(`  [dry-run] would reset ${count} product units to available`);
  } else {
    const result = await ProductUnit.updateMany(unitFilter, {
      $set: { status: PRODUCT_UNIT_STATUS.AVAILABLE },
      $unset: { currentRental: 1 },
    });
    console.log(`  Reset ${result.modifiedCount} product units to available`);
  }

  // Clear branch managers that are not super admins
  const branchManagerFilter = {
    manager: { $ne: null, $nin: superAdminIds },
  };
  if (dryRun) {
    const count = await Branch.countDocuments(branchManagerFilter);
    console.log(`  [dry-run] would clear manager on ${count} branches`);
  } else {
    const result = await Branch.updateMany(branchManagerFilter, { $set: { manager: null } });
    console.log(`  Cleared manager on ${result.modifiedCount} branches`);
  }

  // Delete non-super-admin users
  const userFilter = { role: { $ne: ROLES.SUPER_ADMIN } };
  if (dryRun) {
    const count = await User.countDocuments(userFilter);
    const sample = await User.find(userFilter).select('email role').limit(10).lean();
    console.log(`  [dry-run] would delete ${count} users`);
    sample.forEach((u) => console.log(`    - ${u.email} (${u.role})`));
    if (count > sample.length) console.log(`    … and ${count - sample.length} more`);
  } else {
    const result = await User.deleteMany(userFilter);
    console.log(`  Deleted ${result.deletedCount} non-super-admin users`);
  }

  // Recalculate product unit counts
  const products = await Product.find({}).select('_id name').lean();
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
      ? '[fresh-start] Dry run complete.'
      : '[fresh-start] Done. Kept categories, products, units, branches, and super admin users.',
  );
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('[fresh-start] Failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
