import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ProductUnit from '../models/ProductUnit.js';
import { PRODUCT_UNIT_STATUS } from '../models/constants/enums.js';

/**
 * Recalculate product totalUnits / availableUnits from units collection.
 * Pass the transaction session when called inside a transaction so the counts
 * include the unit status changes made in that same transaction.
 */
export const syncProductUnitCounts = async (productId, session = null) => {
  const productOid =
    productId instanceof mongoose.Types.ObjectId
      ? productId
      : new mongoose.Types.ObjectId(String(productId?._id || productId));

  // Sequential on purpose: operations sharing a transaction session must not run in parallel.
  const totalUnits = await ProductUnit.countDocuments({
    product: productOid,
    status: { $ne: PRODUCT_UNIT_STATUS.RETIRED },
  }).session(session);
  const availableUnits = await ProductUnit.countDocuments({
    product: productOid,
    status: PRODUCT_UNIT_STATUS.AVAILABLE,
  }).session(session);
  const byStatus = await ProductUnit.aggregate([
    { $match: { product: productOid } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]).session(session);

  await Product.findByIdAndUpdate(productOid, { totalUnits, availableUnits }, { session });

  const statusBreakdown = Object.values(PRODUCT_UNIT_STATUS).reduce((acc, s) => {
    acc[s] = 0;
    return acc;
  }, {});
  byStatus.forEach(({ _id, count }) => {
    if (_id) statusBreakdown[_id] = count;
  });

  return { totalUnits, availableUnits, byStatus: statusBreakdown };
};

export default syncProductUnitCounts;
