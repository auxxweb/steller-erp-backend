import { ROLES } from '../models/constants/enums.js';
import AppError from './AppError.js';

/**
 * Branch admins may manage only employees of their own branch (optionally themselves).
 * They must not view/reset passwords or edit accounts of other branch admins.
 * Super admins are not restricted here.
 */
export const assertBranchAdminCanManage = (actor, user, { allowSelf = false } = {}) => {
  if (actor.role !== ROLES.BRANCH_ADMIN) return;

  if (!actor.branch) throw new AppError('No branch assigned', 403);
  if (user.branch?.toString() !== actor.branch.toString()) {
    throw new AppError('You do not have access to this user', 403);
  }

  const isSelf = actor._id?.toString() === user._id?.toString();
  if (isSelf && allowSelf) return;

  if (user.role !== ROLES.EMPLOYEE) {
    throw new AppError('Branch admins can only manage employee accounts', 403);
  }
};

export default assertBranchAdminCanManage;
