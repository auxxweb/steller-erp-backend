import { ROLES } from '../models/constants/enums.js';
import AppError from './AppError.js';

/**
 * Sales staff see the same branch rental queue as branch admins.
 * Branch filtering is applied in buildRentalFilter / loadRentalForActor.
 */
export const applyEmployeeRentalScope = async (filter, _actor) => filter;

export const assertEmployeeRentalAccess = async (_rental, _actor) => {};

/**
 * Sales staff see all branch invoices (not only ones they created).
 * Branch filtering is applied in listInvoices / getInvoiceById.
 */
export const applyEmployeeInvoiceScope = (filter, _actor) => filter;

export const assertEmployeeInvoiceAccess = (_invoice, _actor) => {};

/** @deprecated kept for dashboard stats if needed later */
export const getEmployeeRentalScope = async (actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return {};
  if (!actor.branch) throw new AppError('No branch assigned to your account', 403);
  return { branch: actor.branch };
};
