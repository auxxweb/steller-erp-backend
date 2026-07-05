import { ROLES } from '../models/constants/enums.js';
import AppError from './AppError.js';

/** Non–super-admin roles must have an assigned branch for scoped queries. */
export const assertActorHasBranch = (actor) => {
  if (actor.role === ROLES.SUPER_ADMIN) return;
  if (!actor.branch) {
    throw new AppError('No branch assigned to your account', 403);
  }
};

/** Apply branch scope to a Mongo filter for non–super-admin actors. */
export const applyActorBranchScope = (filter, actor, queryBranch) => {
  if (actor.role === ROLES.SUPER_ADMIN) {
    if (queryBranch) filter.branch = queryBranch;
    return filter;
  }

  assertActorHasBranch(actor);
  filter.branch = actor.branch;
  return filter;
};
