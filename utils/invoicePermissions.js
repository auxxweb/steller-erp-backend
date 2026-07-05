import { ROLES } from '../models/constants/enums.js';
import AppError from './AppError.js';

/** Super admin, branch admin, and sales staff (not branch-manager employees). */
export const canEditBillAmount = (actor) => {
  if ([ROLES.SUPER_ADMIN, ROLES.BRANCH_ADMIN].includes(actor.role)) return true;
  if (actor.role === ROLES.EMPLOYEE && actor.employeePosition !== 'branch_manager') {
    return true;
  }
  return false;
};

export const assertCanEditBillAmount = (actor) => {
  if (!canEditBillAmount(actor)) {
    throw new AppError('You cannot edit the bill amount', 403);
  }
};
