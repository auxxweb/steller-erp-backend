import Branch from '../models/Branch.js';
import Customer from '../models/Customer.js';
import Guarantor from '../models/Guarantor.js';
import OrganizationSetting from '../models/OrganizationSetting.js';
import Rental from '../models/Rental.js';
import { ROLES } from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { computeRiskScore } from '../utils/riskScore.js';
import * as authService from './authService.js';
import { getMyBranch } from './branchService.js';

export const ORGANIZATION_SETTINGS_KEY = 'default';

const ORG_SETTINGS_CACHE_TTL_MS = 60_000;
let orgSettingsCache = null;
let orgSettingsCacheAt = 0;

const invalidateOrganizationSettingsCache = () => {
  orgSettingsCache = null;
  orgSettingsCacheAt = 0;
};

const DEFAULT_ORGANIZATION_SETTINGS = {
  risk: {
    prebookCancellationLimit: 2,
  },
  gst: {
    gstNumber: '',
    gstPercentage: 18,
    pricesIncludeGst: false,
  },
  attendance: {
    geoFenceEnabled: false,
    latitude: null,
    longitude: null,
    radiusMeters: 100,
    locationLabel: '',
  },
  invoiceShare: {
    whatsappMessage: '',
  },
};

/** Used when the super admin has not set a custom WhatsApp invoice message. */
export const DEFAULT_WHATSAPP_INVOICE_MESSAGE = [
  'Hello {customerName},',
  '',
  'Thank you for choosing {businessName}. Your invoice {invoiceNumber} dated {invoiceDate} is ready.',
  'Total: {total}',
  'Balance due: {balanceDue}',
  '',
  'View your invoice: {invoiceLink}',
].join('\n');

const toNullableNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const normalizeAttendanceSettings = (settings) => {
  const radius = Number(
    settings?.attendance?.radiusMeters ?? DEFAULT_ORGANIZATION_SETTINGS.attendance.radiusMeters,
  );
  return {
    geoFenceEnabled: Boolean(
      settings?.attendance?.geoFenceEnabled ??
        DEFAULT_ORGANIZATION_SETTINGS.attendance.geoFenceEnabled,
    ),
    latitude: toNullableNumber(settings?.attendance?.latitude),
    longitude: toNullableNumber(settings?.attendance?.longitude),
    radiusMeters: Number.isFinite(radius)
      ? Math.min(50000, Math.max(10, Math.round(radius)))
      : DEFAULT_ORGANIZATION_SETTINGS.attendance.radiusMeters,
    locationLabel: String(
      settings?.attendance?.locationLabel ?? DEFAULT_ORGANIZATION_SETTINGS.attendance.locationLabel,
    ).trim(),
  };
};

const publicAttendanceSettings = (attendance) => {
  const enabled = Boolean(attendance?.geoFenceEnabled);
  if (!enabled) {
    return { geoFenceEnabled: false };
  }
  return {
    geoFenceEnabled: true,
    latitude: attendance.latitude,
    longitude: attendance.longitude,
    radiusMeters: attendance.radiusMeters,
    locationLabel: attendance.locationLabel || '',
  };
};

const normalizeOrganizationSettings = (settings) => ({
  risk: {
    prebookCancellationLimit: Number(
      settings?.risk?.prebookCancellationLimit ??
        DEFAULT_ORGANIZATION_SETTINGS.risk.prebookCancellationLimit,
    ),
  },
  gst: {
    gstNumber: String(settings?.gst?.gstNumber ?? DEFAULT_ORGANIZATION_SETTINGS.gst.gstNumber)
      .trim()
      .toUpperCase(),
    gstPercentage: (() => {
      const n = Number(settings?.gst?.gstPercentage ?? DEFAULT_ORGANIZATION_SETTINGS.gst.gstPercentage);
      return Number.isFinite(n) ? n : DEFAULT_ORGANIZATION_SETTINGS.gst.gstPercentage;
    })(),
    pricesIncludeGst: Boolean(
      settings?.gst?.pricesIncludeGst ?? DEFAULT_ORGANIZATION_SETTINGS.gst.pricesIncludeGst,
    ),
  },
  attendance: normalizeAttendanceSettings(settings),
  invoiceShare: {
    whatsappMessage: String(settings?.invoiceShare?.whatsappMessage ?? '').trim().slice(0, 1000),
  },
});

/**
 * Geo-fence for a branch: organisation switch + location, overridden by the branch's
 * own punch location when one is configured (multi-branch organisations).
 */
export const getAttendanceGeoFenceConfig = async (branchId = null) => {
  const organization = await getOrganizationSettings();
  const base = organization.attendance;
  if (!base.geoFenceEnabled || !branchId) return base;

  const branch = await Branch.findById(branchId).select('attendanceLocation name').lean();
  const loc = branch?.attendanceLocation;
  if (!Number.isFinite(loc?.latitude) || !Number.isFinite(loc?.longitude)) return base;

  return {
    ...base,
    latitude: loc.latitude,
    longitude: loc.longitude,
    radiusMeters: Number.isFinite(loc.radiusMeters) ? loc.radiusMeters : base.radiusMeters,
    locationLabel: loc.locationLabel || branch.name || base.locationLabel,
  };
};

export const getPublicAttendanceGeoFence = async (branchId = null) =>
  publicAttendanceSettings(await getAttendanceGeoFenceConfig(branchId));

export const getOrganizationSettings = async () => {
  const now = Date.now();
  if (orgSettingsCache && now - orgSettingsCacheAt < ORG_SETTINGS_CACHE_TTL_MS) {
    return orgSettingsCache;
  }

  const settings = await OrganizationSetting.findOne({ key: ORGANIZATION_SETTINGS_KEY }).lean();
  orgSettingsCache = settings
    ? normalizeOrganizationSettings(settings)
    : normalizeOrganizationSettings(DEFAULT_ORGANIZATION_SETTINGS);
  orgSettingsCacheAt = now;
  return orgSettingsCache;
};

const recalculateCustomerRisksForSettings = async (organizationSettings) => {
  const customers = await Customer.find();

  for (const customer of customers) {
    const [rentals, guarantorCount] = await Promise.all([
      Rental.find({ customer: customer._id }).select('status rentalType').lean(),
      Guarantor.countDocuments({ customer: customer._id }),
    ]);

    const result = computeRiskScore({
      customer,
      rentals,
      guarantorCount,
      prebookCancellationLimit: organizationSettings.risk.prebookCancellationLimit,
    });

    customer.riskScore = result.score;
    customer.riskLevel = result.level;
    customer.riskFactors = result.factors;
    customer.riskCalculatedAt = new Date();
    await customer.save();
  }
};

const mergeBranchSettings = (branch, payload) => {
  const current = branch.settings?.toObject?.() || branch.settings || {};
  const nextSettings = { ...current, ...payload.settings };
  if (payload.settings?.invoice) {
    nextSettings.invoice = { ...(current.invoice || {}), ...payload.settings.invoice };
  }
  branch.settings = nextSettings;

  if (payload.timezone !== undefined) branch.timezone = payload.timezone?.trim() || 'Asia/Kolkata';
  if (payload.currency !== undefined) branch.currency = payload.currency?.trim()?.toUpperCase() || 'INR';
};

export const getWorkspaceSettings = async (actor) => {
  const user = await authService.getUserProfile(actor._id);
  const organization = await getOrganizationSettings();
  const result = {
    user: user.toSafeJSON(),
    features: {
      branchSettings: false,
      workspaceLinks: false,
      organizationSettings: false,
    },
    branch: null,
    organization: null,
    gstPolicy: organization.gst,
    attendance: publicAttendanceSettings(organization.attendance),
  };

  if (actor.role === ROLES.SUPER_ADMIN) {
    result.features.workspaceLinks = true;
    result.features.organizationSettings = true;
    result.organization = organization;
    return result;
  }

  if ([ROLES.BRANCH_ADMIN, ROLES.EMPLOYEE].includes(actor.role)) {
    if (!actor.branch) throw new AppError('No branch assigned to your account', 403);
    const branch = await getMyBranch(actor);
    result.branch = branch.toPublicJSON();
    result.attendance = await getPublicAttendanceGeoFence(actor.branch);
    if (actor.role === ROLES.BRANCH_ADMIN) {
      result.features.branchSettings = true;
    }
  }

  return result;
};

export const updateOrganizationSettings = async (actor, payload) => {
  if (actor.role !== ROLES.SUPER_ADMIN) {
    throw new AppError('Only super admins can update organisation settings', 403);
  }

  const current = await getOrganizationSettings();
  const next = {
    risk: {
      ...current.risk,
      ...(payload.risk || {}),
    },
    gst: {
      ...current.gst,
      ...(payload.gst || {}),
    },
    attendance: {
      ...current.attendance,
      ...(payload.attendance || {}),
    },
    invoiceShare: {
      ...current.invoiceShare,
      ...(payload.invoiceShare || {}),
    },
  };

  const normalized = normalizeOrganizationSettings(next);

  const settings = await OrganizationSetting.findOneAndUpdate(
    { key: ORGANIZATION_SETTINGS_KEY },
    {
      key: ORGANIZATION_SETTINGS_KEY,
      risk: normalized.risk,
      gst: normalized.gst,
      attendance: normalized.attendance,
      invoiceShare: normalized.invoiceShare,
      updatedBy: actor._id,
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );

  const organization = settings.toPublicJSON
    ? settings.toPublicJSON()
    : normalizeOrganizationSettings(settings);
  invalidateOrganizationSettingsCache();
  // Risk scores depend only on risk settings — skip the (slow) recalculation otherwise.
  if (payload.risk) {
    await recalculateCustomerRisksForSettings(organization);
  }

  return organization;
};

export const updateBranchSettings = async (actor, payload) => {
  if (actor.role !== ROLES.BRANCH_ADMIN) {
    throw new AppError('Only branch admins can update branch settings here', 403);
  }
  if (!actor.branch) throw new AppError('No branch assigned to your account', 403);

  const branch = await Branch.findById(actor.branch);
  if (!branch) throw new AppError('Branch not found', 404);

  mergeBranchSettings(branch, payload);
  await branch.save();

  return branch.toPublicJSON();
};
