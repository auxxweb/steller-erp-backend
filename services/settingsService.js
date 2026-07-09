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
});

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
  };

  const normalized = normalizeOrganizationSettings(next);

  const settings = await OrganizationSetting.findOneAndUpdate(
    { key: ORGANIZATION_SETTINGS_KEY },
    {
      key: ORGANIZATION_SETTINGS_KEY,
      risk: normalized.risk,
      gst: normalized.gst,
      updatedBy: actor._id,
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );

  const organization = settings.toPublicJSON();
  invalidateOrganizationSettingsCache();
  await recalculateCustomerRisksForSettings(organization);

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
