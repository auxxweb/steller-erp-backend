import { resolveInvoiceLogoSrc } from '../utils/defaultInvoiceLogo.js';

const formatMoney = (n) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const formatDate = (d) => {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Printable HTML invoice (browser print → PDF).
 * Styled to match the Stellar ERP UI — neutral surfaces, indigo accent, rounded cards.
 */
export const renderInvoiceHtml = (invoice) => {
  const biz = invoice.businessSnapshot || {};
  const cust = invoice.customerSnapshot || {};
  const amounts = invoice.amounts || {};
  const lines = invoice.lineItems || [];
  const payments = invoice.payments || [];

  const logoSrc = resolveInvoiceLogoSrc(biz.logoUrl);
  const isDefaultLogo = !String(biz.logoUrl ?? '').trim();

  const lineRows = lines
    .map(
      (line) => `
      <tr>
        <td>${escapeHtml(line.description)}</td>
        <td style="text-align:center">${line.quantity}</td>
        <td style="text-align:right">${formatMoney(line.unitPrice)}</td>
        <td style="text-align:right;font-weight:500">${formatMoney(line.lineTotal)}</td>
      </tr>`,
    )
    .join('');

  const paymentRows = payments.length
    ? payments
        .map(
          (p) => `
      <tr>
        <td>${formatDate(p.paidAt)}</td>
        <td>${escapeHtml(p.method || 'cash')}</td>
        <td style="text-align:right;font-weight:500">${formatMoney(p.amount)}</td>
        <td>${escapeHtml(p.notes || '')}</td>
      </tr>`,
        )
        .join('')
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Invoice ${escapeHtml(invoice.invoiceNumber)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      color: #171717;
      background: #fafafa;
      margin: 0;
      padding: 24px;
      font-size: 14px;
      line-height: 1.5;
    }
    .page {
      max-width: 800px;
      margin: 0 auto;
      background: #fff;
      border: 1px solid #e5e5e5;
      border-radius: 12px;
      padding: 32px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.06);
    }
    .logo-bar {
      margin-bottom: 20px;
      padding-bottom: 20px;
      border-bottom: 1px solid #e5e5e5;
    }
    .logo {
      max-height: 72px;
      max-width: 220px;
      height: auto;
      width: auto;
      object-fit: contain;
      display: block;
    }
    .logo--default { filter: invert(1); }
    .header {
      display: flex;
      justify-content: space-between;
      gap: 24px;
      margin-bottom: 28px;
      padding-bottom: 24px;
      border-bottom: 1px solid #e5e5e5;
    }
    h1 { font-size: 20px; font-weight: 600; margin-bottom: 4px; }
    .invoice-title {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #6366f1;
      margin-bottom: 4px;
    }
    .invoice-num { font-family: ui-monospace, monospace; font-size: 18px; font-weight: 600; }
    .muted { color: #737373; font-size: 13px; }
    .badge {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 999px;
      background: #f5f5f5;
      font-size: 11px;
      font-weight: 500;
      text-transform: capitalize;
      margin-top: 6px;
    }
    .badge.credit { background: #fef3c7; color: #92400e; }
    .section-label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #737373;
      margin-bottom: 6px;
    }
    .bill-block { margin-bottom: 24px; }
    .bill-name { font-weight: 600; font-size: 15px; }
    table.items { width: 100%; border-collapse: collapse; margin: 16px 0 24px; }
    table.items th {
      text-align: left;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #737373;
      padding: 10px 8px;
      border-bottom: 2px solid #e5e5e5;
    }
    table.items td {
      padding: 10px 8px;
      border-bottom: 1px solid #f5f5f5;
      vertical-align: top;
    }
    .totals-wrap { display: flex; justify-content: flex-end; }
    table.totals { width: 280px; border-collapse: collapse; }
    table.totals td { padding: 5px 0; border: none; }
    table.totals .sep td { border-top: 1px solid #e5e5e5; padding-top: 10px; }
    table.totals .total td { font-weight: 700; font-size: 16px; }
    table.totals .balance td { color: #6366f1; font-weight: 700; font-size: 16px; }
    table.payments { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
    table.payments th, table.payments td { padding: 8px; border-bottom: 1px solid #f5f5f5; text-align: left; }
    table.payments th { color: #737373; font-size: 11px; text-transform: uppercase; }
    .notes { margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e5e5; }
    @media print {
      body { background: #fff; padding: 0; }
      .page { border: none; box-shadow: none; border-radius: 0; padding: 12px; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="page">
    ${logoSrc ? `<div class="logo-bar"><img class="logo${isDefaultLogo ? ' logo--default' : ''}" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(biz.name || 'Stellar')}" /></div>` : ''}
    <div class="header">
      <div>
        <h1>${escapeHtml(biz.name || 'Stellar Rentals')}</h1>
        <p class="muted">${escapeHtml(biz.address || '')}</p>
        <p class="muted">${escapeHtml(biz.phone || '')}${biz.email ? ` · ${escapeHtml(biz.email)}` : ''}</p>
        ${biz.gstin ? `<p class="muted">GSTIN: ${escapeHtml(biz.gstin)}</p>` : ''}
      </div>
      <div style="text-align:right">
        <p class="invoice-title">Tax Invoice</p>
        <p class="invoice-num">${escapeHtml(invoice.invoiceNumber)}</p>
        <p class="muted">Date: ${formatDate(invoice.issueDate)}</p>
        <p class="muted">Due: ${formatDate(invoice.dueDate)}</p>
        <span class="badge">${escapeHtml(invoice.status?.replace(/_/g, ' ') || 'draft')}</span>
        ${invoice.isCredit ? '<span class="badge credit">Credit</span>' : ''}
        ${invoice.isLocked ? '<span class="badge">Closed</span>' : ''}
      </div>
    </div>

    <div style="display:flex;gap:48px;margin-bottom:8px">
      <div class="bill-block">
        <p class="section-label">Bill to</p>
        <p class="bill-name">${escapeHtml(cust.name || '')}</p>
        <p class="muted">${escapeHtml(cust.phone || '')}</p>
        <p class="muted">${escapeHtml(cust.email || '')}</p>
        <p class="muted">${escapeHtml(cust.address || '')}</p>
        ${cust.gstin ? `<p class="muted">GSTIN: ${escapeHtml(cust.gstin)}</p>` : ''}
      </div>
      ${
        invoice.rental?.rentalNumber
          ? `<div><p class="section-label">Rental</p><p style="font-weight:500">${escapeHtml(invoice.rental.rentalNumber)}</p></div>`
          : ''
      }
    </div>

    <table class="items">
      <thead>
        <tr>
          <th>Description</th>
          <th style="text-align:center">Qty</th>
          <th style="text-align:right">Rate</th>
          <th style="text-align:right">Amount</th>
        </tr>
      </thead>
      <tbody>${lineRows}</tbody>
    </table>

    <div class="totals-wrap">
      <table class="totals">
        <tr><td class="muted">Bill amount</td><td style="text-align:right">${formatMoney(amounts.subtotal)}</td></tr>
        ${amounts.discount ? `<tr><td class="muted">Discount</td><td style="text-align:right">−${formatMoney(amounts.discount)}</td></tr>` : ''}
        ${amounts.lateFee ? `<tr><td class="muted">Late fee</td><td style="text-align:right">${formatMoney(amounts.lateFee)}</td></tr>` : ''}
        ${amounts.damageFee ? `<tr><td class="muted">Damage fee</td><td style="text-align:right">${formatMoney(amounts.damageFee)}</td></tr>` : ''}
        ${
          amounts.gstEnabled !== false
            ? `<tr><td class="muted">GST (${amounts.gstRate || 0}%)</td><td style="text-align:right">${formatMoney(amounts.tax)}</td></tr>`
            : ''
        }
        <tr class="total sep"><td>Total</td><td style="text-align:right">${formatMoney(amounts.total)}</td></tr>
        <tr><td class="muted">Advance paid</td><td style="text-align:right">−${formatMoney(amounts.advanceAmount)}</td></tr>
        <tr><td class="muted">Other payments</td><td style="text-align:right">−${formatMoney(amounts.amountPaid)}</td></tr>
        <tr class="balance sep"><td>Balance due</td><td style="text-align:right">${formatMoney(amounts.balanceDue)}</td></tr>
      </table>
    </div>

    ${
      paymentRows
        ? `<div style="margin-top:28px">
        <p class="section-label">Payment history</p>
        <table class="payments">
          <thead><tr><th>Date</th><th>Method</th><th style="text-align:right">Amount</th><th>Notes</th></tr></thead>
          <tbody>${paymentRows}</tbody>
        </table>
      </div>`
        : ''
    }

    ${invoice.notes ? `<div class="notes"><strong>Notes:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}
    ${invoice.terms ? `<p class="muted" style="margin-top:12px">${escapeHtml(invoice.terms)}</p>` : ''}
  </div>

  <div class="no-print" style="margin-top:24px;text-align:center">
    <button type="button" onclick="window.print()"
      style="padding:10px 20px;font-size:14px;border:0;border-radius:8px;background:#6366f1;color:#fff;cursor:pointer;font-weight:500">
      Print / Save as PDF
    </button>
  </div>
  <script>
    (function () {
      function triggerPrint() {
        setTimeout(function () { window.print(); }, 250);
      }
      var logo = document.querySelector('.logo');
      if (logo && !logo.complete) {
        logo.addEventListener('load', triggerPrint);
        logo.addEventListener('error', triggerPrint);
      } else if (document.readyState === 'complete') {
        triggerPrint();
      } else {
        window.addEventListener('load', triggerPrint);
      }
    })();
  </script>
</body>
</html>`;
};

export const buildWhatsAppShareText = (invoice) => {
  const amounts = invoice.amounts || {};
  const cust = invoice.customerSnapshot || {};
  return [
    `Invoice ${invoice.invoiceNumber}`,
    `Customer: ${cust.name || '—'}`,
    `Total: ${formatMoney(amounts.total)}`,
    `Advance: ${formatMoney(amounts.advanceAmount)}`,
    `Balance: ${formatMoney(amounts.balanceDue)}`,
    invoice.isCredit ? '(Credit sale)' : '',
  ]
    .filter(Boolean)
    .join('\n');
};
