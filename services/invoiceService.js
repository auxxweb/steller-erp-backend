import Invoice from '../models/Invoice.js';
import Rental from '../models/Rental.js';
import RentalItem from '../models/RentalItem.js';
import Customer from '../models/Customer.js';
import Branch from '../models/Branch.js';
import {
  INVOICE_PAYMENT_TYPE,
  INVOICE_STATUS,
  RENTAL_STATUS,
  ROLES,
} from '../models/constants/enums.js';
import AppError from '../utils/AppError.js';
import { syncCustomerOutstandingBalance } from '../utils/customerBalance.js';
import {
  applyEmployeeInvoiceScope,
  assertEmployeeInvoiceAccess,
  toBranchObjectId,
  branchRefIdString,
} from '../utils/employeeScope.js';
import { generateDocumentNumber } from '../utils/documentNumber.js';
import { recalculateInvoiceAmounts, sumInvoicePayments, hasRecordedPayments } from '../utils/invoiceCalculations.js';
import {
  resolveSubtotalOverride,
  syncRentalAmountsFromInvoice,
  buildInvoiceLineItemsFromRental,
  seedInvoiceAmountOverrides,
  repairInvoiceFromRental,
  resolveInvoiceAmountsForDisplay,
} from '../utils/invoiceRentalSync.js';
import { assertCanEditBillAmount } from '../utils/invoicePermissions.js';
import { resolveInvoiceDateRange } from '../utils/invoiceDateFilters.js';
import { notifyPaymentEvent } from './workflow/workflowNotificationService.js';
import { runWorkflowTransaction } from './workflow/runTransaction.js';
import { getRentalById } from './rentalService.js';
import crypto from 'node:crypto';
import { renderInvoiceHtml } from './invoiceTemplateService.js';
import {
  getOrganizationSettings,
  DEFAULT_WHATSAPP_INVOICE_MESSAGE,
} from './settingsService.js';
import env from '../config/env.js';
import { isOriginAllowed } from '../config/cors.js';
import { formatDisplayDate } from '../utils/dateFormat.js';
import {
  invoiceGstOverrides,
  normalizeGstPolicy,
} from '../utils/gstPolicy.js';
import { toPublicJson } from '../utils/modelPublicJson.js';

const POPULATE = [
  { path: 'customer', select: 'name phone email address gstin' },
  { path: 'branch', select: 'name code phone email address settings' },
  { path: 'rental', select: 'rentalNumber status' },
];

const formatAddress = (addr) => {
  if (!addr) return '';
  if (typeof addr === 'string') return addr;
  return [addr.line1, addr.line2, addr.city, addr.state, addr.pincode]
    .filter(Boolean)
    .join(', ');
};

const buildBusinessSnapshot = (branch, orgGst) => {
  const inv = branch?.settings?.invoice || {};
  return {
    name: inv.businessName || branch?.name || 'Stellar Rentals',
    logoUrl: inv.logoUrl || '',
    phone: branch?.phone || '',
    email: branch?.email || '',
    address: formatAddress(branch?.address),
    gstin: orgGst?.gstNumber || inv.gstin || '',
    website: inv.website || '',
  };
};

const resolveGstDefaults = (orgGst, branch, rental) => {
  const policy = normalizeGstPolicy(orgGst);
  const gstRate = policy.gstPercentage ?? rental?.taxRate ?? branch?.settings?.taxRate ?? 18;
  return {
    gstRate,
    gstEnabled: !policy.pricesIncludeGst,
    pricesIncludeGst: policy.pricesIncludeGst,
  };
};

const buildCustomerSnapshot = (customer) => ({
  name: customer?.name || '',
  phone: customer?.phone || '',
  email: customer?.email || '',
  address: formatAddress(customer?.address),
  gstin: customer?.gstin || '',
});

const buildLineItemsFromRental = buildInvoiceLineItemsFromRental;

/** Recompute totals from line items, adjustments, and payment history. */
const reconcileInvoiceAmounts = (invoice, overrides = {}) => {
  const amountPaid = sumInvoicePayments(invoice);
  return applyAmountsToInvoice(invoice, { ...overrides, amountPaid });
};

const reconcileInvoiceWithOrgPolicy = async (invoice, extraOverrides = {}) => {
  const orgGst = (await getOrganizationSettings()).gst;
  reconcileInvoiceAmounts(invoice, invoiceGstOverrides(orgGst, extraOverrides));
};

const persistReconciledInvoice = async (invoice) => {
  await reconcileInvoiceWithOrgPolicy(invoice);
  syncInvoiceStatusFromAmounts(invoice);
  await invoice.save();
  if (invoice.rental) {
    await syncRentalAmountsFromInvoice(invoice.rental, invoice);
  }
  return invoice;
};

const maybePersistInvoiceRepair = async (invoice, rental) => {
  if (!rental || (Number(invoice.amounts?.total) || 0) > 0) return invoice;

  const items = await RentalItem.find({ rental: rental._id || rental })
    .populate('product', 'name sku')
    .populate('productUnit', 'serialNumber uniqueCode');

  if (!repairInvoiceFromRental(invoice, rental, items)) {
    await persistReconciledInvoice(invoice);
    return invoice;
  }

  await persistReconciledInvoice(invoice);
  return invoice;
};

const applyAmountsToInvoice = (invoice, overrides = {}) => {
  const subtotalOverride = resolveSubtotalOverride(invoice, overrides);

  const amounts = recalculateInvoiceAmounts({
    lineItems: invoice.lineItems,
    subtotalOverride,
    discount: overrides.discount ?? invoice.amounts?.discount ?? 0,
    lateFee: overrides.lateFee ?? invoice.amounts?.lateFee ?? 0,
    damageFee: overrides.damageFee ?? invoice.amounts?.damageFee ?? 0,
    gstEnabled: overrides.gstEnabled ?? invoice.amounts?.gstEnabled ?? true,
    gstRate: overrides.gstRate ?? invoice.amounts?.gstRate ?? 18,
    advanceAmount: overrides.advanceAmount ?? invoice.amounts?.advanceAmount ?? 0,
    amountPaid: overrides.amountPaid ?? invoice.amounts?.amountPaid ?? 0,
  });

  invoice.amounts = {
    ...invoice.amounts,
    subtotal: amounts.subtotal,
    discount: amounts.discount,
    lateFee: amounts.lateFee,
    damageFee: amounts.damageFee,
    tax: amounts.tax,
    total: amounts.total,
    advanceAmount: amounts.advanceAmount,
    amountPaid: amounts.amountPaid,
    balanceDue: amounts.balanceDue,
    gstEnabled: amounts.gstEnabled,
    gstRate: amounts.gstRate,
  };

  return invoice;
};

const assertInvoiceEditable = (invoice) => {
  if (invoice.status === INVOICE_STATUS.VOID) {
    throw new AppError('Cannot edit a void invoice', 400);
  }
  if (invoice.isLocked) {
    throw new AppError('Invoice is closed and cannot be edited', 400);
  }
};

const syncInvoiceStatusFromAmounts = (invoice) => {
  if (invoice.status === INVOICE_STATUS.VOID) return;

  const balance = invoice.amounts?.balanceDue ?? 0;
  const total = invoice.amounts?.total ?? 0;
  const collected = (invoice.amounts?.advanceAmount ?? 0) + (invoice.amounts?.amountPaid ?? 0);

  if (balance <= 0 && total > 0) {
    invoice.status = INVOICE_STATUS.PAID;
    if (!invoice.paidAt) invoice.paidAt = new Date();
  } else if (balance <= 0 && total <= 0 && !invoice.isLocked) {
    invoice.status = INVOICE_STATUS.DRAFT;
    invoice.paidAt = undefined;
  } else if (collected > 0 && balance > 0 && balance < total) {
    invoice.status = INVOICE_STATUS.PARTIALLY_PAID;
  } else if (balance > 0 && collected === 0 && !invoice.isLocked) {
    invoice.status = INVOICE_STATUS.DRAFT;
    invoice.paidAt = undefined;
  } else if (invoice.isLocked) {
    invoice.status = INVOICE_STATUS.ISSUED;
  }
};

export const listInvoices = async (actor, query = {}) => {
  const filter = {};
  if (actor.role !== ROLES.SUPER_ADMIN) {
    const branchId = toBranchObjectId(actor.branch);
    if (!branchId) throw new AppError('No branch assigned to your account', 403);
    filter.branch = branchId;
  } else if (query.branch) {
    const branchId = toBranchObjectId(query.branch);
    if (branchId) filter.branch = branchId;
  }

  if (query.status) filter.status = query.status;
  if (query.customer) filter.customer = query.customer;
  if (query.rental) filter.rental = query.rental;
  if (query.isLocked === 'true') filter.isLocked = true;
  if (query.isLocked === 'false') filter.isLocked = false;
  if (query.credit === 'outstanding') {
    // Credit invoices with a balance still due (matches the dashboard "Credit amount").
    filter.isCredit = true;
    filter['amounts.balanceDue'] = { $gt: 0 };
    if (!query.status) filter.status = { $nin: [INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED] };
  } else if (query.credit === 'true') {
    filter.isCredit = true;
  }

  const dateRange = resolveInvoiceDateRange(query);
  if (dateRange) filter.issueDate = dateRange;

  if (query.search?.trim()) {
    const term = query.search.trim();
    const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ invoiceNumber: regex }, { 'customerSnapshot.name': regex }];
  }

  applyEmployeeInvoiceScope(filter, actor);

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const [invoices, total] = await Promise.all([
    Invoice.find(filter).populate(POPULATE).sort({ issueDate: -1 }).skip(skip).limit(limit).lean(),
    Invoice.countDocuments(filter),
  ]);

  const orgGst = (await getOrganizationSettings()).gst;

  const zeroTotalRentalIds = invoices
    .filter((inv) => (Number(inv.amounts?.total) || 0) <= 0 && inv.rental)
    .map((inv) => inv.rental._id || inv.rental);

  const rentalsById = new Map();
  const rentalItemsByRental = new Map();

  if (zeroTotalRentalIds.length > 0) {
    const [rentals, rentalItems] = await Promise.all([
      Rental.find({ _id: { $in: zeroTotalRentalIds } }).select('amounts taxRate').lean(),
      RentalItem.find({ rental: { $in: zeroTotalRentalIds } })
        .populate('product', 'name sku')
        .populate('productUnit', 'serialNumber uniqueCode')
        .lean(),
    ]);
    rentals.forEach((r) => rentalsById.set(r._id.toString(), r));
    rentalItems.forEach((item) => {
      const key = item.rental.toString();
      if (!rentalItemsByRental.has(key)) rentalItemsByRental.set(key, []);
      rentalItemsByRental.get(key).push(item);
    });
  }

  return {
    invoices: invoices.map((invoice) => {
      const json = toPublicJson(Invoice, invoice);
      if ((Number(json.amounts?.total) || 0) > 0 || !invoice.rental) return json;

      const rentalId = (invoice.rental._id || invoice.rental).toString();
      const rental = rentalsById.get(rentalId);
      if (!rental) return json;

      json.amounts = resolveInvoiceAmountsForDisplay(
        invoice,
        rental,
        rentalItemsByRental.get(rentalId) || [],
        orgGst,
      );
      return json;
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
};

export const getInvoiceById = async (id, actor) => {
  const invoice = await Invoice.findById(id).populate(POPULATE);
  if (!invoice) throw new AppError('Invoice not found', 404);
  const invoiceBranch = branchRefIdString(invoice.branch);
  const actorBranch = branchRefIdString(actor.branch);
  if (actor.role !== ROLES.SUPER_ADMIN && invoiceBranch !== actorBranch) {
    throw new AppError('Access denied', 403);
  }
  assertEmployeeInvoiceAccess(invoice, actor);

  if (invoice.rental) {
    const rental = await Rental.findById(invoice.rental._id || invoice.rental);
    if (rental) await maybePersistInvoiceRepair(invoice, rental);
  } else {
    await persistReconciledInvoice(invoice);
  }

  return invoice;
};

/**
 * Create or return existing draft invoice for a returned rental (one per rental).
 */
export const createOrGetDraftInvoiceFromRental = async (rentalId, actor) => {
  await getRentalById(rentalId, actor, { includeItems: false });

  const rental = await Rental.findById(rentalId).populate('branch', 'code name phone email address settings');
  if (!rental) throw new AppError('Rental not found', 404);

  if (
    ![RENTAL_STATUS.RETURNED, RENTAL_STATUS.PARTIALLY_RETURNED, RENTAL_STATUS.CLOSED].includes(
      rental.status,
    )
  ) {
    throw new AppError('Invoice is created after equipment return', 400);
  }

  if (rental.invoice) {
    const existing = await Invoice.findById(rental.invoice).populate(POPULATE);
    // A void/cancelled invoice is kept for the record, but the rental gets a new draft.
    if (existing && ![INVOICE_STATUS.VOID, INVOICE_STATUS.CANCELLED].includes(existing.status)) {
      await maybePersistInvoiceRepair(existing, rental);
      return existing;
    }
  }

  return buildDraftInvoiceForRental(rental, actor);
};

export const buildDraftInvoiceForRental = async (rental, actor) => {
  const customer = await Customer.findById(rental.customer);
  if (!customer) throw new AppError('Customer not found', 404);

  const items = await RentalItem.find({ rental: rental._id })
    .populate('product', 'name sku')
    .populate('productUnit', 'serialNumber uniqueCode');
  const branch = rental.branch?._id ? rental.branch : await Branch.findById(rental.branch);
  const branchCode = branch?.code || 'BR';
  const orgSettings = await getOrganizationSettings();
  const { gstRate, gstEnabled } = resolveGstDefaults(orgSettings.gst, branch, rental);
  const lineItems = buildLineItemsFromRental(items, gstRate);
  const amountSeed = seedInvoiceAmountOverrides(rental, lineItems);

  const advanceAmount = rental.amounts?.deposit ?? 0;

  return runWorkflowTransaction(async (session) => {
    const opts = session ? { session } : {};
    const invoiceNumber = await generateDocumentNumber(
      Invoice,
      'invoiceNumber',
      branch?.settings?.invoicePrefix || 'INV',
      branchCode,
    );

    const draft = {
      invoiceNumber,
      branch: branch._id || branch,
      customer: customer._id,
      rental: rental._id,
      status: INVOICE_STATUS.DRAFT,
      isLocked: false,
      issueDate: new Date(),
      dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      customerSnapshot: buildCustomerSnapshot(customer),
      businessSnapshot: buildBusinessSnapshot(branch, orgSettings.gst),
      lineItems,
      amounts: {
        ...amountSeed,
        discount: rental.amounts?.discount ?? 0,
        lateFee: rental.amounts?.lateFee ?? 0,
        damageFee: rental.amounts?.damageFee ?? 0,
        advanceAmount,
        amountPaid: 0,
        gstEnabled,
        gstRate,
      },
      payment: { type: INVOICE_PAYMENT_TYPE.CASH, cashAmount: 0, onlineAmount: 0 },
      terms: branch?.settings?.invoice?.terms || '',
      createdBy: actor._id,
    };

    const [invoice] = await Invoice.create([draft], opts);
    applyAmountsToInvoice(invoice, invoiceGstOverrides(orgSettings.gst, draft.amounts));
    await invoice.save(opts);

    rental.invoice = invoice._id;
    await rental.save(opts);

    await invoice.populate(POPULATE);
    return invoice;
  }).then(async (invoice) => {
    await syncRentalAmountsFromInvoice(rental._id, invoice);
    return invoice;
  });
};

/**
 * @deprecated Use createOrGetDraftInvoiceFromRental — kept for manual generate endpoint.
 */
export const generateInvoiceFromRental = async (rentalId, actor, options = {}) => {
  const invoice = await createOrGetDraftInvoiceFromRental(rentalId, actor);
  if (options.finalize) {
    return finalizeInvoice(invoice._id, actor);
  }
  return invoice;
};

export const updateInvoice = async (id, actor, payload) => {
  const invoice = await getInvoiceById(id, actor);
  assertInvoiceEditable(invoice);

  if (hasRecordedPayments(invoice)) {
    if (payload.amounts?.subtotal !== undefined) {
      throw new AppError('Bill amount cannot be changed after a payment has been recorded', 400);
    }
  } else if (payload.amounts?.subtotal !== undefined) {
    assertCanEditBillAmount(actor);
  }

  if (payload.customerSnapshot) {
    invoice.customerSnapshot = {
      ...invoice.customerSnapshot?.toObject?.() || invoice.customerSnapshot,
      ...payload.customerSnapshot,
    };
  }

  if (payload.businessSnapshot) {
    invoice.businessSnapshot = {
      ...invoice.businessSnapshot?.toObject?.() || invoice.businessSnapshot,
      ...payload.businessSnapshot,
    };
  }

  if (payload.lineItems) {
    invoice.lineItems = payload.lineItems.map((line) => ({
      description: line.description,
      product: line.product,
      rentalItem: line.rentalItem,
      quantity: line.quantity ?? 1,
      unitPrice: line.unitPrice ?? 0,
      taxRate: line.taxRate ?? 0,
      lineTotal:
        line.lineTotal ??
        (line.quantity ?? 1) * (line.unitPrice ?? 0),
    }));
  }

  if (payload.isCredit !== undefined) invoice.isCredit = payload.isCredit;
  if (payload.notes !== undefined) invoice.notes = payload.notes;
  if (payload.terms !== undefined) invoice.terms = payload.terms;
  if (payload.dueDate) invoice.dueDate = new Date(payload.dueDate);

  if (payload.payment) {
    invoice.payment = {
      ...invoice.payment?.toObject?.() || invoice.payment,
      ...payload.payment,
    };
  }

  const amountOverrides = payload.amounts ? { ...payload.amounts } : {};
  const orgSettings = await getOrganizationSettings();
  reconcileInvoiceAmounts(
    invoice,
    invoiceGstOverrides(orgSettings.gst, amountOverrides),
  );
  syncInvoiceStatusFromAmounts(invoice);

  if (invoice.payment?.type === INVOICE_PAYMENT_TYPE.SPLIT) {
    const cash = Number(invoice.payment.cashAmount) || 0;
    const online = Number(invoice.payment.onlineAmount) || 0;
    if (Math.abs(cash + online - invoice.amounts.balanceDue) > 1) {
      throw new AppError('Cash + online must equal balance due for split payment', 400);
    }
  }

  await invoice.save();
  await syncCustomerOutstandingBalance(invoice.customer);
  if (invoice.rental) {
    await syncRentalAmountsFromInvoice(invoice.rental, invoice);
  }
  await invoice.populate(POPULATE);
  return invoice;
};

/**
 * Record a partial or full payment against an invoice (works on closed invoices).
 */
export const recordInvoicePayment = async (id, actor, payload) => {
  const invoice = await getInvoiceById(id, actor);
  if (invoice.status === INVOICE_STATUS.VOID) {
    throw new AppError('Cannot record payment on a void invoice', 400);
  }

  const amount = Math.max(0, Number(payload.amount) || 0);
  if (amount <= 0) {
    throw new AppError('Payment amount must be greater than zero', 400);
  }

  const balance = invoice.amounts?.balanceDue ?? 0;
  if (balance <= 0) {
    throw new AppError(
      'No balance due on this bill. Save bill changes first, or the advance may already cover the full amount.',
      400,
    );
  }
  if (amount > balance + 0.01) {
    throw new AppError(`Payment exceeds balance due (₹${balance})`, 400);
  }

  const paidAt = payload.paidAt ? new Date(payload.paidAt) : new Date();
  if (Number.isNaN(paidAt.getTime())) {
    throw new AppError('Invalid payment date', 400);
  }

  const method = payload.method || INVOICE_PAYMENT_TYPE.CASH;
  if (!Object.values(INVOICE_PAYMENT_TYPE).includes(method)) {
    throw new AppError('Invalid payment method', 400);
  }

  if (!invoice.payments) invoice.payments = [];
  invoice.payments.push({
    amount,
    method,
    paidAt,
    notes: payload.notes?.trim(),
    recordedBy: actor._id,
  });

  await reconcileInvoiceWithOrgPolicy(invoice);
  syncInvoiceStatusFromAmounts(invoice);

  await invoice.save();
  await syncCustomerOutstandingBalance(invoice.customer);
  if (invoice.rental) {
    await syncRentalAmountsFromInvoice(invoice.rental, invoice);
  }
  await invoice.populate(POPULATE);

  await notifyPaymentEvent({
    branchId: invoice.branch._id || invoice.branch,
    customerId: invoice.customer._id?.toString() || invoice.customer.toString(),
    title: 'Payment received',
    body: `₹${amount} on ${invoice.invoiceNumber} — balance ₹${invoice.amounts?.balanceDue ?? 0}`,
    data: { invoiceId: invoice._id.toString() },
  });

  return invoice;
};

/**
 * Close job — lock invoice (no further edits).
 */
export const finalizeInvoice = async (id, actor) => {
  const invoice = await getInvoiceById(id, actor);
  if (invoice.isLocked) return invoice;

  await reconcileInvoiceWithOrgPolicy(invoice);

  const balance = invoice.amounts?.balanceDue ?? 0;
  // Credit invoices may be closed with a balance outstanding (collected later).
  if (balance > 0 && !invoice.isCredit) {
    throw new AppError(
      `Cannot close job while balance is due (₹${balance}). Record payment first.`,
      400,
    );
  }

  invoice.isLocked = true;
  invoice.lockedAt = new Date();
  invoice.lockedBy = actor._id;

  if (invoice.isCredit && balance > 0) {
    invoice.status = INVOICE_STATUS.ISSUED;
  } else if (balance <= 0 && (invoice.amounts?.total ?? 0) > 0) {
    invoice.status = INVOICE_STATUS.PAID;
    invoice.paidAt = new Date();
  } else if (balance <= 0) {
    invoice.status = INVOICE_STATUS.DRAFT;
  } else if ((invoice.amounts?.advanceAmount ?? 0) + (invoice.amounts?.amountPaid ?? 0) > 0) {
    invoice.status = INVOICE_STATUS.PARTIALLY_PAID;
  } else {
    invoice.status = INVOICE_STATUS.ISSUED;
  }

  await invoice.save();
  await syncCustomerOutstandingBalance(invoice.customer);
  if (invoice.rental) {
    await syncRentalAmountsFromInvoice(invoice.rental, invoice);
  }
  await invoice.populate(POPULATE);

  await notifyPaymentEvent({
    branchId: invoice.branch._id || invoice.branch,
    customerId: invoice.customer._id?.toString() || invoice.customer.toString(),
    title: 'Invoice finalized',
    body: `Invoice ${invoice.invoiceNumber} — balance ₹${balance}`,
    data: { invoiceId: invoice._id.toString() },
  });

  if (invoice.rental) {
    const rental = await Rental.findById(invoice.rental);
    if (rental && rental.status === RENTAL_STATUS.RETURNED) {
      rental.status = RENTAL_STATUS.CLOSED;
      rental.updatedBy = actor._id;
      await rental.save();
    }
  }

  return invoice;
};

export const getInvoiceHtml = async (id, actor) => {
  const invoice = await getInvoiceById(id, actor);
  const json = invoice.toPublicJSON();
  return renderInvoiceHtml(json);
};

const SHARE_TOKEN_RE = /^[a-f0-9]{48}$/;

/**
 * Public base URL of the web app (where /invoice/view/:token lives). Prefers the
 * caller's app URL when its origin is an allowed CORS origin, else APP_URL.
 */
const resolveAppBaseUrl = (requested) => {
  if (requested) {
    try {
      const url = new URL(String(requested));
      if (['http:', 'https:'].includes(url.protocol) && isOriginAllowed(url.origin)) {
        return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
      }
    } catch {
      // fall through to APP_URL
    }
  }
  return String(env.appUrl || '').replace(/\/+$/, '');
};

/** wa.me needs the number in international format, digits only. Indian 10-digit → 91. */
const toWhatsAppNumber = (phone) => {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
};

const formatShareMoney = (n) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Fill {placeholders}; the invoice link is always included even if the template omits it. */
export const buildWhatsAppInvoiceMessage = (template, invoice, link) => {
  const amounts = invoice.amounts || {};
  const values = {
    customerName: invoice.customerSnapshot?.name || 'Customer',
    businessName: invoice.businessSnapshot?.name || 'us',
    invoiceNumber: invoice.invoiceNumber || '',
    invoiceDate: formatDisplayDate(invoice.issueDate),
    total: formatShareMoney(amounts.total),
    balanceDue: formatShareMoney(amounts.balanceDue),
    invoiceLink: link,
  };
  const source = String(template || '').trim() || DEFAULT_WHATSAPP_INVOICE_MESSAGE;
  let text = source.replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match,
  );
  if (!text.includes(link)) text = `${text}\n\n${link}`;
  return text;
};

export const getWhatsAppShareUrl = async (id, actor, { baseUrl } = {}) => {
  const invoice = await getInvoiceById(id, actor);

  if (!invoice.shareToken) {
    // Atomic so two simultaneous shares can't mint different tokens.
    const token = crypto.randomBytes(24).toString('hex');
    const updated = await Invoice.findOneAndUpdate(
      { _id: invoice._id, $or: [{ shareToken: null }, { shareToken: { $exists: false } }] },
      { $set: { shareToken: token } },
      { new: true },
    );
    invoice.shareToken = updated?.shareToken || (await Invoice.findById(invoice._id).select('shareToken').lean())?.shareToken;
  }

  const link = `${resolveAppBaseUrl(baseUrl)}/invoice/view/${invoice.shareToken}`;
  const organization = await getOrganizationSettings();
  const message = buildWhatsAppInvoiceMessage(
    organization.invoiceShare?.whatsappMessage,
    invoice.toPublicJSON(),
    link,
  );
  const phone = toWhatsAppNumber(invoice.customerSnapshot?.phone);
  return {
    url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    link,
    message,
  };
};

/** Customer-facing invoice (no login) via the unguessable share token. */
export const getPublicInvoiceByToken = async (token) => {
  if (!SHARE_TOKEN_RE.test(String(token || ''))) {
    throw new AppError('Invoice link is invalid', 404);
  }
  const invoice = await Invoice.findOne({ shareToken: token }).populate(POPULATE);
  if (!invoice) throw new AppError('Invoice link is invalid or has expired', 404);
  // Same amount reconciliation as the staff view, so both always match.
  if (invoice.rental) {
    const rental = await Rental.findById(invoice.rental._id || invoice.rental);
    if (rental) await maybePersistInvoiceRepair(invoice, rental);
  } else {
    await persistReconciledInvoice(invoice);
  }
  const json = invoice.toPublicJSON();
  return {
    invoiceNumber: json.invoiceNumber,
    html: renderInvoiceHtml(json, { autoPrint: false }),
  };
};

export const voidInvoice = async (id, actor, reason) => {
  const invoice = await getInvoiceById(id, actor);
  if (invoice.status === INVOICE_STATUS.VOID) throw new AppError('Invoice already void', 400);

  invoice.status = INVOICE_STATUS.VOID;
  invoice.voidedAt = new Date();
  invoice.voidReason = reason?.trim();
  invoice.isLocked = true;
  await invoice.save();
  await syncCustomerOutstandingBalance(invoice.customer);
  return invoice;
};
