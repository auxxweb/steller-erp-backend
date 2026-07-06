import QRCode from 'qrcode';
import sharp from 'sharp';
import env from '../config/env.js';

/**
 * Build canonical QR payload for a product unit.
 */
export const buildUnitQrPayload = (unit) => {
  const id = unit._id?.toString() || unit.id;
  return `stellar://unit/${id}`;
};

/**
 * Generate QR code as PNG data URL.
 */
export const generateQrDataUrl = async (payload, options = {}) => {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: options.width || 280,
    color: { dark: '#0a0a0a', light: '#ffffff' },
  });
};

/**
 * Generate QR for a product unit (payload + data URL).
 * Uses existing qrPayload when set (e.g. asset id STLR-CAM-001).
 */
export const generateUnitQr = async (unit, options = {}) => {
  const payload = options.payload || buildUnitQrPayload(unit);
  const dataUrl = await generateQrDataUrl(payload, options);
  const scanUrl = `${env.appUrl}/scan/unit/${unit._id}`;

  return { payload, dataUrl, scanUrl };
};

/**
 * Assign a human-readable QR payload (asset id) and persist image on the unit.
 */
export const assignUnitQrPayload = async (unit, payload, options = {}) => {
  const text = String(payload).trim();
  if (!text) throw new Error('QR payload is required');

  unit.qrPayload = text;
  unit.assetTag = options.assetTag?.trim()?.toUpperCase() || text.toUpperCase();
  const qr = await generateUnitQr(unit, { payload: text, ...options });
  unit.qrCode = qr.dataUrl;
  await unit.save();

  return qr;
};

export const generateQrBuffer = async (payload, options = {}) => {
  return QRCode.toBuffer(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: options.width || 280,
    color: { dark: '#0a0a0a', light: '#ffffff' },
    type: 'png',
  });
};

const escapeXml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * QR PNG with serial label centered below the code (for print / ZIP export).
 */
export const generateQrLabelBuffer = async (payload, label, options = {}) => {
  const qrSize = options.width || 280;
  const padding = 16;
  const labelHeight = 40;
  const width = qrSize + padding * 2;
  const height = qrSize + padding * 2 + labelHeight;
  const serial = String(label || '').trim() || '—';
  const fontSize = serial.length > 24 ? 10 : serial.length > 18 ? 12 : 14;

  const qrBuffer = await generateQrBuffer(payload, { width: qrSize, margin: 1 });

  const labelSvg = Buffer.from(
    `<svg width="${width}" height="${labelHeight}" xmlns="http://www.w3.org/2000/svg">
      <text
        x="50%"
        y="26"
        text-anchor="middle"
        font-family="ui-monospace, Menlo, Consolas, monospace"
        font-size="${fontSize}"
        fill="#0a0a0a"
      >${escapeXml(serial)}</text>
    </svg>`,
  );

  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite([
      { input: qrBuffer, top: padding, left: padding },
      { input: labelSvg, top: qrSize + padding * 2, left: 0 },
    ])
    .png()
    .toBuffer();
};

export default generateUnitQr;
