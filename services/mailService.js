import nodemailer from 'nodemailer';
import env from '../config/env.js';

let transporter = null;

export const isMailConfigured = () => Boolean(env.smtp.host);

const getTransporter = () => {
  if (!isMailConfigured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
    });
  }
  return transporter;
};

/**
 * Send an email. Returns false (never throws) when mail is not configured or sending fails,
 * so callers like forgot-password keep their no-enumeration response.
 */
export const sendMail = async ({ to, subject, text, html }) => {
  const tx = getTransporter();
  if (!tx) return false;
  try {
    await tx.sendMail({ from: env.smtp.from, to, subject, text, html });
    return true;
  } catch (err) {
    console.error('[mail] Failed to send email:', err.message);
    return false;
  }
};

const escapeHtml = (value = '') =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const sendPasswordResetEmail = async ({ to, name, resetUrl, expiresMinutes }) =>
  sendMail({
    to,
    subject: 'Reset your Steller password',
    text:
      `Hi ${name || ''},\n\nWe received a request to reset your password.\n` +
      `Open this link to choose a new password (valid for ${expiresMinutes} minutes):\n${resetUrl}\n\n` +
      'If you did not request this, you can ignore this email.',
    html:
      `<p>Hi ${escapeHtml(name || '')},</p><p>We received a request to reset your password.</p>` +
      `<p><a href="${escapeHtml(resetUrl)}">Choose a new password</a> (valid for ${expiresMinutes} minutes).</p>` +
      '<p>If you did not request this, you can ignore this email.</p>',
  });
