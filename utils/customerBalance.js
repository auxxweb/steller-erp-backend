import mongoose from 'mongoose';
import Customer from '../models/Customer.js';
import Invoice from '../models/Invoice.js';
import { INVOICE_STATUS } from '../models/constants/enums.js';

/** Normalize customer ref (ObjectId, string, or populated doc) for queries. */
export const normalizeCustomerId = (customerId) => {
  if (!customerId) return null;
  const raw = customerId._id ?? customerId;
  if (raw instanceof mongoose.Types.ObjectId) return raw;
  const str = String(raw);
  if (mongoose.Types.ObjectId.isValid(str)) return new mongoose.Types.ObjectId(str);
  return null;
};

/**
 * Sum open invoice balances for a customer (does not persist).
 */
export const computeCustomerOutstandingBalance = async (customerId) => {
  const objectId = normalizeCustomerId(customerId);
  if (!objectId) return 0;

  const [result] = await Invoice.aggregate([
    {
      $match: {
        customer: objectId,
        status: { $nin: [INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED] },
        'amounts.balanceDue': { $gt: 0 },
      },
    },
    { $group: { _id: null, total: { $sum: '$amounts.balanceDue' } } },
  ]);

  return result?.total ?? 0;
};

/**
 * Recompute customer outstanding from open invoice balances and persist on profile.
 */
export const syncCustomerOutstandingBalance = async (customerId) => {
  const objectId = normalizeCustomerId(customerId);
  if (!objectId) return 0;

  const outstanding = await computeCustomerOutstandingBalance(objectId);
  await Customer.findByIdAndUpdate(objectId, { outstandingBalance: outstanding });
  return outstanding;
};
