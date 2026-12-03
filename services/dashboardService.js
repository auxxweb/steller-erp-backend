import Rental from '../models/Rental.js';
import RentalTimeline from '../models/RentalTimeline.js';
import Invoice from '../models/Invoice.js';
import Customer from '../models/Customer.js';
import Product from '../models/Product.js';
import Branch from '../models/Branch.js';
import User from '../models/User.js';
import {
  RENTAL_STATUS,
  ROLES,
  USER_STATUS,
  COMMON_INVENTORY_BRANCH_CODE,
  CUSTOMER_STATUS,
  INVOICE_STATUS,
} from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { OUT_ON_RENT_STATUSES } from '../utils/rentalConstants.js';
import { resolveDatePeriodRange } from '../utils/datePeriodFilters.js';
import { getMyBranch } from './branchService.js';
import { applyEmployeeRentalScope, toBranchObjectId } from '../utils/employeeScope.js';
import { summarizeRentalJobs } from './reportService.js';

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** YYYY-MM-DD in local (business) time — must match $dateToString's timezone below. */
const localDateKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const trendTimezone = () => process.env.TZ || 'Asia/Kolkata';

const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

const branchFilter = (actor) => {
  if (actor.role === ROLES.BRANCH_ADMIN || actor.role === ROLES.EMPLOYEE) {
    const branchId = toBranchObjectId(actor.branch);
    return branchId ? { branch: branchId } : null;
  }
  return {};
};

/** Gear that has left the shop — excludes reserved/confirmed bookings. */
const outOnRentFilter = (base = {}) => ({
  ...base,
  status: { $in: OUT_ON_RENT_STATUSES },
  $and: [
    ...(base.$and || []),
    {
      $or: [
        { actualStartAt: { $ne: null } },
        { pickedUpAt: { $ne: null } },
      ],
    },
  ],
});

const assertBranch = (actor) => {
  const f = branchFilter(actor);
  if (f === null) throw new AppError('No branch assigned to your account', 403);
  return f;
};

const statusPie = (byStatus, labels = {}) =>
  Object.entries(byStatus)
    .filter(([, count]) => count > 0)
    .map(([key, value]) => ({
      id: key,
      label: labels[key] || key.replace(/_/g, ' '),
      value,
    }));

const fillTrend = (aggRows, days = 7) => {
  const map = new Map(aggRows.map((r) => [r._id, r.count]));
  const result = [];
  const today = startOfDay(new Date());
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = addDays(today, -i);
    const key = localDateKey(d);
    const label = d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' });
    result.push({ date: key, label, value: map.get(key) || 0 });
  }
  return result;
};

const countTrend = async (Model, match, dateField, days = 7) => {
  const start = addDays(startOfDay(new Date()), -(days - 1));
  const rows = await Model.aggregate([
    { $match: { ...match, [dateField]: { $gte: start } } },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: `$${dateField}`, timezone: trendTimezone() },
        },
        count: { $sum: 1 },
      },
    },
  ]);
  return fillTrend(rows, days);
};

const sumTrend = async (Model, match, dateField, sumField, days = 7) => {
  const start = addDays(startOfDay(new Date()), -(days - 1));
  const rows = await Model.aggregate([
    { $match: { ...match, [dateField]: { $gte: start } } },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: `$${dateField}`, timezone: trendTimezone() },
        },
        count: { $sum: { $ifNull: [`$${sumField}`, 0] } },
      },
    },
  ]);
  return fillTrend(rows, days);
};

const groupByStatus = async (Model, match) => {
  const rows = await Model.aggregate([{ $match: match }, { $group: { _id: '$status', count: { $sum: 1 } } }]);
  return rows.reduce((acc, { _id, count }) => {
    if (_id) acc[_id] = count;
    return acc;
  }, {});
};

const recentActivity = async ({ rentalMatch, invoiceMatch, includeSales, limit = 12 }) => {
  const queries = [
    Rental.find(rentalMatch)
      .select('rentalNumber status createdAt customer')
      .populate('customer', 'name')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
  ];

  if (includeSales && invoiceMatch) {
    queries.push(
      Invoice.find(invoiceMatch)
        .select('invoiceNumber status issueDate amounts.total customerSnapshot')
        .sort({ issueDate: -1 })
        .limit(limit)
        .lean(),
    );
  }

  const results = await Promise.all(queries);
  const rentals = results[0];
  const invoices = includeSales && invoiceMatch ? results[1] || [] : [];

  const items = [
    ...rentals.map((r) => ({
      id: `rental-${r._id}`,
      type: 'rental',
      title: r.rentalNumber,
      subtitle: `${r.customer?.name || 'Customer'} · ${r.status.replace(/_/g, ' ')}`,
      at: r.createdAt,
      entityId: r._id.toString(),
    })),
    ...invoices.map((inv) => ({
      id: `invoice-${inv._id}`,
      type: 'invoice',
      title: inv.invoiceNumber,
      subtitle: `${inv.customerSnapshot?.name || 'Customer'} · ₹${Number(inv.amounts?.total || 0).toLocaleString('en-IN')}`,
      at: inv.issueDate,
      entityId: inv._id.toString(),
    })),
  ];

  return items.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, limit);
};

const rentalStatusLabels = Object.fromEntries(
  Object.values(RENTAL_STATUS).map((s) => [s, s.replace(/_/g, ' ')]),
);

const invoiceStatusLabels = {
  draft: 'Draft',
  issued: 'Issued',
  partially_paid: 'Partially paid',
  paid: 'Paid',
  overdue: 'Overdue',
  void: 'Void',
  cancelled: 'Cancelled',
};

const PERIOD_LABELS = {
  today: 'today',
  yesterday: 'yesterday',
  this_week: 'this week',
  this_month: 'this month',
  this_year: 'this year',
  custom: 'the selected dates',
};

const resolveDashboardPeriod = (query = {}) => {
  const period = query.period || 'this_month';
  const range = resolveDatePeriodRange({
    period,
    from: query.from,
    to: query.to,
  });
  const fallback = resolveDatePeriodRange({ period: 'this_month' });
  const applied = range || fallback;
  const appliedPeriod = range ? period : 'this_month';
  return {
    period: appliedPeriod,
    range: applied,
    label: PERIOD_LABELS[appliedPeriod] || 'this month',
    from: applied?.$gte || null,
    to: applied?.$lt || null,
  };
};

const withCreatedAt = (match, range) =>
  range ? { ...match, createdAt: range } : { ...match };

const withIssueDate = (match, range) =>
  range ? { ...match, issueDate: range } : { ...match };

const jobMoneyKpis = (summary, periodLabel) => [
  {
    id: 'bookingsPeriod',
    label: 'Jobs created',
    value: summary.totalJobs || 0,
    format: 'number',
    hint: `Rental bookings created ${periodLabel}.`,
  },
  {
    id: 'jobValue',
    label: 'Job value',
    value: summary.totalAmount || 0,
    format: 'currency',
    hint: 'Quoted/billed total of those jobs (paid + still unpaid).',
  },
  {
    id: 'collected',
    label: 'Collected',
    value: summary.totalPaid || 0,
    format: 'currency',
    hint: 'Cash actually received on those jobs (payments + advances).',
  },
  {
    id: 'outstanding',
    label: 'Outstanding',
    value: summary.totalBalance || 0,
    format: 'currency',
    hint: 'Amount still due on those jobs.',
  },
  {
    id: 'deposits',
    label: 'Deposits',
    value: summary.totalDeposit || 0,
    format: 'currency',
    hint: 'Advance/deposit collected. Already included in Collected.',
  },
];

const buildRentalCharts = async (match) => {
  const byStatus = await groupByStatus(Rental, match);
  const trend = await countTrend(Rental, match, 'createdAt');
  return {
    rentalStatus: statusPie(byStatus, rentalStatusLabels),
    rentalsTrend: trend,
  };
};

const buildSalesCharts = async (match) => {
  const byStatus = await groupByStatus(Invoice, match);
  const trend = await sumTrend(Invoice, match, 'issueDate', 'amounts.total');
  return {
    invoiceStatus: statusPie(byStatus, invoiceStatusLabels),
    salesTrend: trend,
  };
};

export const getDashboard = async (actor, query = {}) => {
  const period = resolveDashboardPeriod(query);
  switch (actor.role) {
    case ROLES.SUPER_ADMIN:
      return getSuperAdminDashboard(actor, period);
    case ROLES.BRANCH_ADMIN:
      return getBranchAdminDashboard(actor, period);
    case ROLES.EMPLOYEE:
      return getEmployeeDashboard(actor, period);
    default:
      throw new AppError('Dashboard not available for this role', 403);
  }
};

/** Outstanding credit: balance still due on credit invoices (live, not date-filtered). */
export const OUTSTANDING_CREDIT_MATCH = {
  isCredit: true,
  status: { $nin: [INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED] },
  'amounts.balanceDue': { $gt: 0 },
};

const sumOutstandingCredit = async (match = {}) => {
  const [row] = await Invoice.aggregate([
    { $match: { ...match, ...OUTSTANDING_CREDIT_MATCH } },
    { $group: { _id: null, total: { $sum: '$amounts.balanceDue' }, count: { $sum: 1 } } },
  ]);
  return { total: row?.total || 0, count: row?.count || 0 };
};

const snapshotKpi = (id, label, value, hint, format = 'number') => ({
  id,
  label,
  value,
  format,
  hint,
});

async function getSuperAdminDashboard(actor, period) {
  const rentalMatch = {};
  const invoiceMatch = {};
  const rentalPeriodMatch = withCreatedAt(rentalMatch, period.range);
  const invoicePeriodMatch = withIssueDate(invoiceMatch, period.range);

  const [
    branchCount,
    userCount,
    customerCount,
    productCount,
    activeRentals,
    jobSummary,
    chartsRental,
    chartsSales,
    activity,
    creditOutstanding,
    blacklistedCustomers,
  ] = await Promise.all([
    Branch.countDocuments({
      status: 'active',
      code: { $ne: COMMON_INVENTORY_BRANCH_CODE },
    }),
    User.countDocuments({ status: { $ne: USER_STATUS.INACTIVE } }),
    Customer.countDocuments(),
    Product.countDocuments(),
    Rental.countDocuments(outOnRentFilter(rentalMatch)),
    summarizeRentalJobs(rentalPeriodMatch),
    buildRentalCharts(rentalPeriodMatch),
    buildSalesCharts(invoicePeriodMatch),
    recentActivity({
      rentalMatch: rentalPeriodMatch,
      invoiceMatch: invoicePeriodMatch,
      includeSales: true,
    }),
    sumOutstandingCredit(invoiceMatch),
    Customer.countDocuments({ status: CUSTOMER_STATUS.BLOCKED }),
  ]);

  return {
    role: actor.role,
    features: { sales: true, reports: true, branches: true },
    period: {
      value: period.period,
      label: period.label,
    },
    kpis: [
      snapshotKpi(
        'activeRentals',
        'Out on rent now',
        activeRentals,
        'Gear currently with customers. This is live, not limited by the date filter.',
      ),
      ...jobMoneyKpis(jobSummary, period.label),
      snapshotKpi(
        'creditOutstanding',
        'Credit amount',
        creditOutstanding.total,
        `Balance still due on ${creditOutstanding.count} credit invoice(s). Live, not limited by the date filter.`,
        'currency',
      ),
      snapshotKpi(
        'blacklistedCustomers',
        'Blacklisted customers',
        blacklistedCustomers,
        'Customers currently blocked from renting.',
      ),
      snapshotKpi(
        'customers',
        'Customers',
        customerCount,
        'All customer records in the system.',
      ),
      snapshotKpi(
        'branches',
        'Active branches',
        branchCount,
        'Operating branches (excludes the shared inventory pool).',
      ),
      snapshotKpi(
        'users',
        'Users',
        userCount,
        'Staff accounts that are not inactive.',
      ),
      snapshotKpi(
        'products',
        'Products',
        productCount,
        'Products in the catalog.',
      ),
    ],
    charts: { ...chartsRental, ...chartsSales },
    activity,
  };
}

async function getBranchAdminDashboard(actor, period) {
  const match = assertBranch(actor);
  const branch = await getMyBranch(actor);
  const rentalPeriodMatch = withCreatedAt(match, period.range);
  const invoicePeriodMatch = withIssueDate(match, period.range);

  const [
    staffCount,
    productCount,
    customerCount,
    activeRentals,
    jobSummary,
    chartsRental,
    chartsSales,
    activity,
  ] = await Promise.all([
    User.countDocuments({ branch: match.branch, status: { $ne: USER_STATUS.INACTIVE } }),
    Product.countDocuments({ branch: match.branch }),
    Customer.countDocuments({ branch: match.branch }),
    Rental.countDocuments(outOnRentFilter(match)),
    summarizeRentalJobs(rentalPeriodMatch),
    buildRentalCharts(rentalPeriodMatch),
    buildSalesCharts(invoicePeriodMatch),
    recentActivity({
      rentalMatch: rentalPeriodMatch,
      invoiceMatch: invoicePeriodMatch,
      includeSales: true,
    }),
  ]);

  return {
    role: actor.role,
    features: { sales: true, reports: true, branches: false },
    branch: { id: branch._id.toString(), name: branch.name, code: branch.code },
    period: {
      value: period.period,
      label: period.label,
    },
    kpis: [
      snapshotKpi(
        'activeRentals',
        'Out on rent now',
        activeRentals,
        'Gear currently with customers. This is live, not limited by the date filter.',
      ),
      ...jobMoneyKpis(jobSummary, period.label),
      snapshotKpi(
        'customers',
        'Customers',
        customerCount,
        'Customers linked to this branch.',
      ),
      snapshotKpi(
        'products',
        'Products',
        productCount,
        'Products stored or owned at this branch.',
      ),
      snapshotKpi(
        'staff',
        'Team members',
        staffCount,
        'Active staff assigned to this branch.',
      ),
    ],
    charts: { ...chartsRental, ...chartsSales },
    activity,
  };
}

async function getEmployeeDashboard(actor, period) {
  const match = assertBranch(actor);
  const rentalMatch = await applyEmployeeRentalScope({ ...match }, actor);
  const rentalPeriodMatch = withCreatedAt(rentalMatch, period.range);
  const invoicePeriodMatch = withIssueDate(match, period.range);

  const [
    activeRentals,
    jobSummary,
    invoicesGenerated,
    returnsMarked,
    chartsRental,
    activity,
  ] = await Promise.all([
    Rental.countDocuments(outOnRentFilter(rentalMatch)),
    summarizeRentalJobs(rentalPeriodMatch),
    Invoice.countDocuments(invoicePeriodMatch),
    RentalTimeline.countDocuments({
      branch: match.branch,
      performedBy: actor._id,
      event: { $in: ['pickup_completed', 'return_processed'] },
      ...(period.range ? { createdAt: period.range } : {}),
    }),
    buildRentalCharts(rentalPeriodMatch),
    recentActivity({
      rentalMatch: rentalPeriodMatch,
      invoiceMatch: invoicePeriodMatch,
      includeSales: true,
      limit: 12,
    }),
  ]);

  return {
    role: actor.role,
    features: { sales: false, invoices: true, reports: false, branches: false },
    period: {
      value: period.period,
      label: period.label,
    },
    kpis: [
      snapshotKpi(
        'activeRentals',
        'Out on rent now',
        activeRentals,
        'Gear currently with customers. This is live, not limited by the date filter.',
      ),
      // Employees see job counts only — money cards are for admins.
      jobMoneyKpis(jobSummary, period.label)[0],
      snapshotKpi(
        'invoices',
        'Bills in period',
        invoicesGenerated,
        `Invoices issued ${period.label} at your branch.`,
      ),
      snapshotKpi(
        'returns',
        'Pickups / returns you handled',
        returnsMarked,
        `Pickup and return actions you recorded ${period.label}.`,
      ),
    ],
    // Employees get the job-status pie only (no bookings trend chart).
    charts: { rentalStatus: chartsRental.rentalStatus },
    activity,
  };
}
