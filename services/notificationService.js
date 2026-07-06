import Notification from '../models/Notification.js';
import User from '../models/User.js';
import { NOTIFICATION_CHANNEL, NOTIFICATION_TYPE, ROLES, USER_STATUS } from '../models/constants/enums.js';

const DEFAULT_BRANCH_ROLES = [ROLES.BRANCH_ADMIN, ROLES.EMPLOYEE];

const branchScopeFilter = (actor) => {
  if (!actor || actor.role === ROLES.SUPER_ADMIN || !actor.branch) return null;
  return {
    $or: [
      { branch: actor.branch },
      { branch: null },
      { branch: { $exists: false } },
    ],
  };
};

/**
 * Create in-app notifications for branch staff and super admins.
 * - Super admins receive copies of all branch-scoped alerts.
 * - Branch admin + sales staff only receive alerts for their branch.
 */
export const createNotifications = async ({
  userIds = [],
  branchId = null,
  roles = DEFAULT_BRANCH_ROLES,
  includeSuperAdmins = true,
  includeBranchStaff,
  type = NOTIFICATION_TYPE.SYSTEM,
  title,
  body,
  data = {},
}) => {
  const targetIds = new Set(
    (userIds || []).filter(Boolean).map((id) => id.toString()),
  );

  const shouldIncludeBranchStaff =
    includeBranchStaff ?? (Boolean(branchId) && !(userIds?.length));

  if (branchId && shouldIncludeBranchStaff) {
    const branchUsers = await User.find({
      branch: branchId,
      status: USER_STATUS.ACTIVE,
      role: { $in: roles },
    })
      .select('_id')
      .lean();
    branchUsers.forEach((u) => targetIds.add(u._id.toString()));
  }

  if (includeSuperAdmins) {
    const superAdmins = await User.find({
      role: ROLES.SUPER_ADMIN,
      status: USER_STATUS.ACTIVE,
    })
      .select('_id')
      .lean();
    superAdmins.forEach((u) => targetIds.add(u._id.toString()));
  }

  if (!targetIds.size) return [];

  const docs = [...targetIds].map((userId) => ({
    user: userId,
    branch: branchId || null,
    type,
    channel: NOTIFICATION_CHANNEL.IN_APP,
    title,
    body,
    data,
  }));

  return Notification.insertMany(docs);
};

export const listNotifications = async (userId, query = {}, actor = null) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const filter = { user: userId };
  if (query.unreadOnly === 'true' || query.unreadOnly === true) {
    filter.isRead = false;
  }

  const branchFilter = branchScopeFilter(actor);
  if (branchFilter) {
    filter.$and = [...(filter.$and || []), branchFilter];
  }

  const [notifications, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ ...filter, isRead: false }),
  ]);

  return {
    notifications: notifications.map((n) => ({
      id: n._id,
      type: n.type,
      title: n.title,
      body: n.body,
      isRead: n.isRead,
      readAt: n.readAt,
      data: n.data,
      branch: n.branch,
      createdAt: n.createdAt,
    })),
    unreadCount,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
};

export const markNotificationRead = async (notificationId, userId, actor = null) => {
  const filter = { _id: notificationId, user: userId };
  const branchFilter = branchScopeFilter(actor);
  if (branchFilter) {
    filter.$and = [branchFilter];
  }

  const notification = await Notification.findOneAndUpdate(
    filter,
    { isRead: true, readAt: new Date() },
    { new: true },
  ).lean();

  return notification
    ? {
        id: notification._id,
        isRead: notification.isRead,
        readAt: notification.readAt,
      }
    : null;
};

export const markAllNotificationsRead = async (userId, actor = null) => {
  const filter = { user: userId, isRead: false };
  const branchFilter = branchScopeFilter(actor);
  if (branchFilter) {
    filter.$and = [branchFilter];
  }

  await Notification.updateMany(filter, { isRead: true, readAt: new Date() });
  return { success: true };
};
