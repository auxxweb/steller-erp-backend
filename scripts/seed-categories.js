/**
 * Seed default product categories (active).
 *
 * Usage: node scripts/seed-categories.js
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import Category from '../models/Category.js';
import User from '../models/User.js';
import { CATEGORY_STATUS, ROLES } from '../models/constants/enums.js';
import { slugify } from '../utils/slugify.js';

dotenv.config();

const CATEGORY_NAMES = [
  'Camera',
  'Gimbal',
  'Lens',
  'Light',
  'Light Modifier',
  'Wireless Mic',
  'Battery',
  'SD Card',
  'Trigger',
  'Accessories',
  'Charger',
  'Stand',
];

async function main() {
  await connectDB();

  const actor =
    (await User.findOne({ role: ROLES.SUPER_ADMIN, status: 'active' })) ||
    (await User.findOne({ role: ROLES.SUPER_ADMIN }));

  let created = 0;
  let skipped = 0;

  for (let i = 0; i < CATEGORY_NAMES.length; i += 1) {
    const name = CATEGORY_NAMES[i];
    const slug = slugify(name);

    const exists = await Category.findOne({ slug });
    if (exists) {
      if (exists.status !== CATEGORY_STATUS.ACTIVE) {
        exists.status = CATEGORY_STATUS.ACTIVE;
        exists.sortOrder = i + 1;
        await exists.save();
        console.log(`  Updated (reactivated): ${name}`);
        created += 1;
      } else {
        console.log(`  Skipped (exists): ${name}`);
        skipped += 1;
      }
      continue;
    }

    await Category.create({
      name,
      slug,
      status: CATEGORY_STATUS.ACTIVE,
      sortOrder: i + 1,
      createdBy: actor?._id,
    });
    console.log(`  Created: ${name}`);
    created += 1;
  }

  console.log(`[seed-categories] Done. Created/updated: ${created}, skipped: ${skipped}`);
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('[seed-categories] Failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
