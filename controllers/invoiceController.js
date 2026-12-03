import asyncHandler from '../utils/asyncHandler.js';
import * as invoiceService from '../services/invoiceService.js';
import { getOrganizationSettings } from '../services/settingsService.js';

const withGstPolicy = async (invoice) => {
  const organization = await getOrganizationSettings();
  return {
    invoice: invoice.toPublicJSON(),
    gstPolicy: organization.gst,
  };
};

export const list = asyncHandler(async (req, res) => {
  const data = await invoiceService.listInvoices(req.user, req.query);
  res.status(200).json({ success: true, data });
});

export const getOne = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.getInvoiceById(req.params.id, req.user);
  res.status(200).json({ success: true, data: await withGstPolicy(invoice) });
});

export const update = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.updateInvoice(req.params.id, req.user, req.body);
  res.status(200).json({
    success: true,
    message: 'Invoice updated',
    data: await withGstPolicy(invoice),
  });
});

export const recordPayment = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.recordInvoicePayment(req.params.id, req.user, req.body);
  res.status(200).json({
    success: true,
    message: 'Payment recorded',
    data: await withGstPolicy(invoice),
  });
});

export const finalize = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.finalizeInvoice(req.params.id, req.user);
  res.status(200).json({
    success: true,
    message: 'Invoice closed',
    data: await withGstPolicy(invoice),
  });
});

export const generateFromRental = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.createOrGetDraftInvoiceFromRental(
    req.params.rentalId,
    req.user,
  );
  res.status(201).json({
    success: true,
    message: 'Invoice draft created',
    data: { invoice: invoice.toPublicJSON() },
  });
});

export const getHtml = asyncHandler(async (req, res) => {
  const html = await invoiceService.getInvoiceHtml(req.params.id, req.user);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

export const getWhatsAppUrl = asyncHandler(async (req, res) => {
  const data = await invoiceService.getWhatsAppShareUrl(req.params.id, req.user, {
    baseUrl: req.query.baseUrl,
  });
  res.status(200).json({ success: true, data });
});

export const voidInvoice = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.voidInvoice(req.params.id, req.user, req.body.reason);
  res.status(200).json({ success: true, data: { invoice: invoice.toPublicJSON() } });
});
