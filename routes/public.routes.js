import { Router } from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import { ipRateLimit } from '../middleware/rateLimit.js';
import { getPublicInvoiceByToken } from '../services/invoiceService.js';

/** Unauthenticated, customer-facing endpoints (shared links). */
const router = Router();

router.use(ipRateLimit({ windowMs: 15 * 60 * 1000, max: 120, message: 'Too many requests.' }));

router.get(
  '/invoices/:token',
  asyncHandler(async (req, res) => {
    const data = await getPublicInvoiceByToken(req.params.token);
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data });
  }),
);

export default router;
