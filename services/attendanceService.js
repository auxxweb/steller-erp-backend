import User from '../models/User.js';
import Attendance from '../models/Attendance.js';
import {
  ROLES,
  ATTENDANCE_STATUS,
  PUNCH_STATE,
  PUNCH_ACTION,
} from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { isWithinRadius } from '../utils/geo.js';
import { getAttendanceGeoFenceConfig, getPublicAttendanceGeoFence } from './settingsService.js';

const startOfDay = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

const endOfDay = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
};

const toDateKey = (d) => {
  const x = new Date(d);
  const y = x.getFullYear();
  const m = String(x.getMonth() + 1).padStart(2, '0');
  const day = String(x.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const assertPunchEligible = (actor) => {
  if (![ROLES.EMPLOYEE, ROLES.BRANCH_ADMIN].includes(actor.role)) {
    throw new AppError('Attendance punch is only available for branch staff', 403);
  }
  if (!actor.branch) {
    throw new AppError('No branch assigned to your account — contact admin', 403);
  }
};

const computeBreakMinutes = (breaks = [], asOf = new Date()) =>
  breaks.reduce((sum, entry) => {
    if (!entry.startedAt) return sum;
    const end = entry.endedAt || asOf;
    return sum + Math.max(0, Math.round((end - new Date(entry.startedAt)) / 60000));
  }, 0);

const recalculateRecordMinutes = (plain, asOf = new Date()) => {
  const breaks = plain.breaks || [];
  const breakMinutes = computeBreakMinutes(breaks, asOf);
  let workMinutes = 0;

  if (plain.checkInAt) {
    const end =
      plain.checkOutAt ||
      ([PUNCH_STATE.WORKING, PUNCH_STATE.ON_BREAK].includes(plain.punchState) ? asOf : null);
    if (end) {
      const gross = Math.max(0, new Date(end) - new Date(plain.checkInAt));
      workMinutes = Math.max(0, Math.round((gross - breakMinutes * 60000) / 60000));
    }
  }

  return { ...plain, breakMinutes, workMinutes };
};

const toPublicRecord = (doc, { live = false } = {}) => {
  const plain = doc.toObject ? doc.toObject() : { ...doc };
  const calculated = live ? recalculateRecordMinutes(plain) : plain;

  const breaks = (calculated.breaks || []).map((b) => ({
    startedAt: b.startedAt,
    endedAt: b.endedAt || null,
  }));

  const punchInPhoto = calculated.punchInPhoto?.url
    ? {
        url: calculated.punchInPhoto.url,
        thumbnailUrl: calculated.punchInPhoto.thumbnailUrl || calculated.punchInPhoto.url,
        capturedAt: calculated.punchInPhoto.capturedAt || null,
      }
    : null;
  const punchOutPhoto = calculated.punchOutPhoto?.url
    ? {
        url: calculated.punchOutPhoto.url,
        thumbnailUrl: calculated.punchOutPhoto.thumbnailUrl || calculated.punchOutPhoto.url,
        capturedAt: calculated.punchOutPhoto.capturedAt || null,
      }
    : null;

  return {
    id: calculated._id?.toString(),
    date: toDateKey(calculated.date || new Date()),
    checkInAt: calculated.checkInAt || null,
    checkOutAt: calculated.checkOutAt || null,
    workMinutes: calculated.workMinutes ?? 0,
    breakMinutes: calculated.breakMinutes ?? 0,
    status: calculated.status,
    punchState: calculated.punchState || PUNCH_STATE.OUT,
    breaks,
    checkInLocation: calculated.checkInLocation || null,
    checkOutLocation: calculated.checkOutLocation || null,
    punchInPhoto,
    punchOutPhoto,
  };
};

const emptyTodayStatus = () => ({
  date: toDateKey(new Date()),
  punchState: PUNCH_STATE.OUT,
  checkInAt: null,
  checkOutAt: null,
  workMinutes: 0,
  breakMinutes: 0,
  breaks: [],
  record: null,
});

const getOrCreateTodayRecord = async (user) => {
  const date = startOfDay();
  let record = await Attendance.findOne({ user: user._id, date });
  if (!record) {
    record = new Attendance({
      user: user._id,
      branch: user.branch,
      date,
      punchState: PUNCH_STATE.OUT,
      status: ATTENDANCE_STATUS.ABSENT,
    });
  }
  return record;
};

const closeOpenBreak = (record, now = new Date()) => {
  const open = record.breaks?.find((b) => b.startedAt && !b.endedAt);
  if (open) open.endedAt = now;
};

const assertCanViewUser = async (targetUserId, actor) => {
  const user = await User.findById(targetUserId).select('branch role');
  if (!user) throw new AppError('User not found', 404);

  if (actor.role === ROLES.SUPER_ADMIN) return user;

  if (actor.role === ROLES.EMPLOYEE) {
    if (targetUserId.toString() !== actor._id.toString()) {
      throw new AppError('You can only view your own attendance', 403);
    }
    return user;
  }

  if (actor.role === ROLES.BRANCH_ADMIN) {
    if (!actor.branch) throw new AppError('No branch assigned', 403);
    if (user.branch?.toString() !== actor.branch.toString()) {
      throw new AppError('You do not have access to this user', 403);
    }
  }

  return user;
};

const GEO_PUNCH_ACTIONS = new Set([PUNCH_ACTION.PUNCH_IN, PUNCH_ACTION.PUNCH_OUT]);

const parsePunchPhoto = (photo) => {
  const url = String(photo?.url || '').trim();
  if (!url) return null;
  return {
    url,
    publicId: String(photo?.publicId || '').trim(),
    thumbnailUrl: String(photo?.thumbnailUrl || url).trim(),
    capturedAt: new Date(),
  };
};

const parsePunchCoords = (extras) => {
  const lat = Number(extras?.latitude);
  const lng = Number(extras?.longitude);
  const accuracy = extras?.accuracy != null ? Number(extras.accuracy) : null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    lat,
    lng,
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
  };
};

const assertGeoPunchRequirements = (geo, extras, action) => {
  if (!geo?.geoFenceEnabled || !GEO_PUNCH_ACTIONS.has(action)) {
    return { location: null, photo: null };
  }

  const coords = parsePunchCoords(extras);
  if (!coords) {
    throw new AppError('Location is required to punch in or out', 400);
  }
  if (coords.lat < -90 || coords.lat > 90 || coords.lng < -180 || coords.lng > 180) {
    throw new AppError('Invalid GPS coordinates', 400);
  }

  if (!Number.isFinite(Number(geo.latitude)) || !Number.isFinite(Number(geo.longitude))) {
    throw new AppError('Punch location is not configured. Contact your administrator.', 503);
  }

  const { inside, distance } = isWithinRadius({
    lat: coords.lat,
    lng: coords.lng,
    centerLat: geo.latitude,
    centerLng: geo.longitude,
    radiusMeters: geo.radiusMeters,
  });

  if (!inside) {
    throw new AppError(
      `You are outside the allowed punch area (${Math.round(distance)} m away; limit is ${geo.radiusMeters} m)`,
      403,
    );
  }

  const photo = parsePunchPhoto(extras?.photo);
  if (!photo) {
    throw new AppError('A shop-background photo is required to punch in or out', 400);
  }

  return {
    location: {
      lat: coords.lat,
      lng: coords.lng,
      accuracy: coords.accuracy,
      distanceMeters: Math.round(distance),
      label: geo.locationLabel || '',
    },
    photo,
  };
};

export const getTodayPunchStatus = async (actor) => {
  assertPunchEligible(actor);

  const geoFence = await getPublicAttendanceGeoFence(actor.branch);
  const record = await Attendance.findOne({ user: actor._id, date: startOfDay() });
  if (!record) {
    return {
      ...emptyTodayStatus(),
      geoFence,
    };
  }

  const publicRecord = toPublicRecord(record, { live: true });
  return {
    ...publicRecord,
    record: publicRecord,
    geoFence,
  };
};

export const punch = async (actor, action, extras = {}) => {
  assertPunchEligible(actor);

  const geo = await getAttendanceGeoFenceConfig(actor.branch);
  const geoPayload = assertGeoPunchRequirements(geo, extras, action);

  const now = new Date();
  const record = await getOrCreateTodayRecord(actor);
  const state = record.punchState || PUNCH_STATE.OUT;

  switch (action) {
    case PUNCH_ACTION.PUNCH_IN: {
      if (state === PUNCH_STATE.WORKING || state === PUNCH_STATE.ON_BREAK) {
        throw new AppError('You are already punched in', 400);
      }
      if (state === PUNCH_STATE.DONE) {
        throw new AppError('You have already punched out for today', 400);
      }
      record.checkInAt = record.checkInAt || now;
      record.checkOutAt = null;
      record.punchState = PUNCH_STATE.WORKING;
      record.status = ATTENDANCE_STATUS.PRESENT;
      record.branch = actor.branch;
      if (geoPayload.location) record.checkInLocation = geoPayload.location;
      if (geoPayload.photo) record.punchInPhoto = geoPayload.photo;
      break;
    }
    case PUNCH_ACTION.START_BREAK: {
      if (state !== PUNCH_STATE.WORKING) {
        throw new AppError('You must be punched in and working to start a break', 400);
      }
      record.breaks.push({ startedAt: now, endedAt: null });
      record.punchState = PUNCH_STATE.ON_BREAK;
      break;
    }
    case PUNCH_ACTION.END_BREAK: {
      if (state !== PUNCH_STATE.ON_BREAK) {
        throw new AppError('You are not currently on a break', 400);
      }
      closeOpenBreak(record, now);
      record.punchState = PUNCH_STATE.WORKING;
      break;
    }
    case PUNCH_ACTION.PUNCH_OUT: {
      if (state === PUNCH_STATE.OUT || state === PUNCH_STATE.DONE) {
        throw new AppError('You are not punched in', 400);
      }
      if (state === PUNCH_STATE.ON_BREAK) {
        closeOpenBreak(record, now);
      }
      record.checkOutAt = now;
      record.punchState = PUNCH_STATE.DONE;
      record.status = ATTENDANCE_STATUS.PRESENT;
      if (geoPayload.location) record.checkOutLocation = geoPayload.location;
      if (geoPayload.photo) record.punchOutPhoto = geoPayload.photo;
      break;
    }
    default:
      throw new AppError('Invalid punch action', 400);
  }

  record.recalculateMinutes(now);
  await record.save();

  const publicRecord = toPublicRecord(record);
  return {
    action,
    ...publicRecord,
    record: publicRecord,
    geoFence: await getPublicAttendanceGeoFence(actor.branch),
  };
};

/**
 * Monthly attendance calendar for a user (punch times per day).
 */
export const getUserAttendanceCalendar = async ({ userId, year, month, actor }) => {
  await assertCanViewUser(userId, actor);

  const y = Number(year);
  const m = Number(month);
  if (!y || !m || m < 1 || m > 12) {
    throw new AppError('Valid year and month are required', 400);
  }

  const monthStart = startOfDay(new Date(y, m - 1, 1));
  const monthEnd = endOfDay(new Date(y, m, 0));

  const records = await Attendance.find({
    user: userId,
    date: { $gte: monthStart, $lte: monthEnd },
  })
    .sort({ date: 1 })
    .lean();

  return {
    year: y,
    month: m,
    records: records.map((r) => toPublicRecord(r)),
  };
};
