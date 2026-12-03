/**
 * Chart data for the Reports pages — always computed over the same filter as
 * the report totals, so charts match the cards (not just the visible page).
 */
import mongoose from 'mongoose';
import Rental from '../models/Rental.js';
import Invoice from '../models/Invoice.js';
import Branch from '../models/Branch.js';
import { INVOICE_STATUS, RENTAL_TYPE } from '../models/constants/enums.js';

const DAY_MS = 86_400_000;
const MAX_DAILY_SPAN_DAYS = 62;
const tz = () => process.env.TZ || 'Asia/Kolkata';
const pad = (n) => String(n).padStart(2, '0');
const humanize = (id) => { const t = String(id || '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const RENTAL_TYPE_LABELS = {
  [RENTAL_TYPE.DIRECT]: 'Direct',
  [RENTAL_TYPE.PREBOOK]: 'Prebook',
};

const PAYMENT_METHOD_LABELS = { cash: 'Cash', online: 'Online', split: 'Split' };

const toPie = (entries) =>
  entries
    .filter((e) => Number(e.value) > 0)
    .map((e) => ({ id: String(e.id), label: e.label, value: round2(e.value) }));

/** Daily buckets for short ranges (up to 62 days), monthly otherwise. */
const resolveGranularity = (range) => {
  if (range?.$gte && range?.$lt) {
    const days = (new Date(range.$lt) - new Date(range.$gte)) / DAY_MS;
    if (days <= MAX_DAILY_SPAN_DAYS) return 'day';
  }
  return 'month';
};

const bucketKeys = (granularity, from, to) => {
  const keys = [];
  if (granularity === 'day') {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    while (d < to && keys.length < 400) {
      keys.push({
        key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        label: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`,
      });
      d.setDate(d.getDate() + 1);
    }
  } else {
    const d = new Date(from.getFullYear(), from.getMonth(), 1);
    while (d <= to && keys.length < 240) {
      keys.push({
        key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
        label: `${pad(d.getMonth() + 1)}/${d.getFullYear()}`,
      });
      d.setMonth(d.getMonth() + 1);
    }
  }
  return keys;
};

const keyToDate = (key, granularity, endOfBucket = false) => {
  const [y, m, d] = key.split('-').map(Number);
  if (granularity === 'day') {
    return endOfBucket ? new Date(y, m - 1, d, 23, 59, 59) : new Date(y, m - 1, d);
  }
  return new Date(y, m - 1, 1);
};

const trendSeries = async (Model, filter, dateField, valueExpr) => {
  const range = filter[dateField];
  const granularity = resolveGranularity(range);
  const format = granularity === 'day' ? '%Y-%m-%d' : '%Y-%m';
  const rows = await Model.aggregate([
    { $match: filter },
    {
      $group: {
        _id: { $dateToString: { format, date: `$${dateField}`, timezone: tz() } },
        value: valueExpr,
      },
    },
  ]);
  const valid = rows.filter((r) => r._id);
  if (!valid.length) return { granularity, points: [] };

  const map = new Map(valid.map((r) => [r._id, r.value]));
  const keys = [...map.keys()].sort();
  const first = range?.$gte ? new Date(range.$gte) : keyToDate(keys[0], granularity);
  const last = range?.$lt
    ? new Date(Math.min(new Date(range.$lt).getTime(), Date.now() + DAY_MS))
    : keyToDate(keys[keys.length - 1], granularity, true);

  const points = bucketKeys(granularity, first, last).map(({ key, label }) => ({
    date: key,
    label,
    value: round2(map.get(key) || 0),
  }));
  return { granularity, points };
};

const byBranch = async (Model, filter, valueExpr) => {
  const rows = await Model.aggregate([
    { $match: filter },
    { $group: { _id: '$branch', value: valueExpr } },
    { $sort: { value: -1 } },
    { $limit: 12 },
  ]);
  const ids = rows.map((r) => r._id).filter(Boolean);
  const branches = await Branch.find({ _id: { $in: ids } }).select('name code').lean();
  const names = new Map(branches.map((b) => [String(b._id), b.name || b.code]));
  return rows
    .filter((r) => r._id)
    .map((r) => ({
      date: String(r._id),
      label: names.get(String(r._id)) || 'Branch',
      value: round2(r.value),
    }));
};

/** Per-branch charts only make sense when the report spans several branches. */
const isBranchScoped = (filter) =>
  filter.branch instanceof mongoose.Types.ObjectId || typeof filter.branch === 'string';

export const buildRentalReportCharts = async (filter, summary, statusLabels = {}) => {
  const [typeRows, trend, branches] = await Promise.all([
    Rental.aggregate([{ $match: filter }, { $group: { _id: '$rentalType', count: { $sum: 1 } } }]),
    trendSeries(Rental, filter, 'createdAt', { $sum: 1 }),
    isBranchScoped(filter) ? Promise.resolve([]) : byBranch(Rental, filter, { $sum: 1 }),
  ]);

  return {
    jobsByStatus: toPie(
      Object.entries(summary.byStatus || {}).map(([id, value]) => ({
        id,
        label: statusLabels[id] || humanize(id),
        value,
      })),
    ),
    jobsByType: toPie(
      typeRows.map((r) => ({
        id: r._id || 'unknown',
        label: RENTAL_TYPE_LABELS[r._id] || 'Other',
        value: r.count,
      })),
    ),
    collection: toPie([
      { id: 'collected', label: 'Collected', value: summary.totalPaid },
      { id: 'outstanding', label: 'Outstanding', value: summary.totalBalance },
    ]),
    jobsTrend: trend.points,
    trendGranularity: trend.granularity,
    jobsByBranch: branches,
  };
};

export const buildSalesReportCharts = async (filter, summary, statusLabels = {}) => {
  const totalExpr = { $sum: { $ifNull: ['$amounts.total', 0] } };
  const [methodRows, trend, branches] = await Promise.all([
    Invoice.aggregate([
      { $match: filter },
      { $unwind: '$payments' },
      {
        $group: {
          _id: '$payments.method',
          value: { $sum: { $ifNull: ['$payments.amount', 0] } },
        },
      },
    ]),
    trendSeries(Invoice, filter, 'issueDate', totalExpr),
    isBranchScoped(filter) ? Promise.resolve([]) : byBranch(Invoice, filter, totalExpr),
  ]);

  return {
    invoicesByStatus: toPie(
      Object.entries(summary.byStatus || {})
        .filter(([id]) => ![INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED].includes(id))
        .map(([id, value]) => ({ id, label: statusLabels[id] || humanize(id), value })),
    ),
    receivedVsDue: toPie([
      { id: 'received', label: 'Received', value: summary.totalReceived },
      { id: 'due', label: 'Balance due', value: summary.balanceDue },
    ]),
    paymentMethods: toPie([
      ...methodRows.map((r) => ({
        id: r._id || 'other',
        label: PAYMENT_METHOD_LABELS[r._id] || 'Other',
        value: r.value,
      })),
      { id: 'advance', label: 'Advance', value: summary.advanceAmount },
    ]),
    salesTrend: trend.points,
    trendGranularity: trend.granularity,
    salesByBranch: branches,
  };
};
