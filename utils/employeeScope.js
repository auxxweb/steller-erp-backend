import mongoose from 'mongoose';
import { ROLES } from '../models/constants/enums.js';
import AppError from './AppError.js';

/**
 * Normalize branch ref (ObjectId | string | populated doc) to ObjectId or null.
 */
export const toBranchObjectId = (branchRef) => {
  if (branchRef == null || branchRef === '') return null;
  if (branchRef instanceof mongoose.Types.ObjectId) return branchRef;
  if (typeof branchRef === 'object') {
    const raw = branchRef._id ?? branchRef.id;
    if (raw == null || raw === '') return null;
    if (raw instanceof mongoose.Types.ObjectId) return raw;
    if (mongoose.Types.ObjectId.isValid(String(raw))) {
      return new mongoose.Types.ObjectId(String(raw));
    }
    return null;
  }
  if (mongoose.Types.ObjectId.isValid(String(branchRef))) {
    return new mongoose.Types.ObjectId(String(branchRef));
  }
  return null;
};

export const branchRefIdString = (branchRef) => {
  const id = toBranchObjectId(branchRef);
  return id ? id.toString() : null;
};

/**
 * Branch staff (employee + branch admin) share one rental queue for their branch.
 * Never filter by createdBy / handledBy — jobs created by any teammate or super admin
 * for this branch must be visible.
 */
export const applyEmployeeRentalScope = async (filter, actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return filter;

  const branchId = toBranchObjectId(actor.branch);
  if (!branchId) {
    throw new AppError('No branch assigned to your account', 403);
  }

  // Ensure branch scope only (overwrite any accidental creator filters).
  filter.branch = branchId;
  delete filter.createdBy;
  delete filter.handledBy;

  return filter;
};

export const assertEmployeeRentalAccess = async (rental, actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return;

  const actorBranch = branchRefIdString(actor.branch);
  const rentalBranch = branchRefIdString(rental.branch);
  if (!actorBranch) {
    throw new AppError('No branch assigned to your account', 403);
  }
  if (rentalBranch !== actorBranch) {
    throw new AppError('You do not have access to this rental', 403);
  }
};

/**
 * Branch staff see all invoices for their branch (not only ones they created).
 */
export const applyEmployeeInvoiceScope = (filter, actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return filter;

  const branchId = toBranchObjectId(actor.branch);
  if (!branchId) {
    throw new AppError('No branch assigned to your account', 403);
  }

  filter.branch = branchId;
  delete filter.createdBy;
  return filter;
};

export const assertEmployeeInvoiceAccess = (invoice, actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return;

  const actorBranch = branchRefIdString(actor.branch);
  const invoiceBranch = branchRefIdString(invoice.branch);
  if (!actorBranch) {
    throw new AppError('No branch assigned to your account', 403);
  }
  if (invoiceBranch !== actorBranch) {
    throw new AppError('You do not have access to this invoice', 403);
  }
};

/** @deprecated use applyEmployeeRentalScope — kept for callers expecting branch-only scope */
export const getEmployeeRentalScope = async (actor) => {
  if (actor.role !== ROLES.EMPLOYEE) return {};
  const branchId = toBranchObjectId(actor.branch);
  if (!branchId) throw new AppError('No branch assigned to your account', 403);
  return { branch: branchId };
};
