import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logoPath = path.join(__dirname, '../assets/steller-logo-full.png');

let cachedDataUri = null;

/** Embedded Stellar logo for printable invoices when branch logoUrl is unset. */
export const getDefaultInvoiceLogoSrc = () => {
  if (cachedDataUri) return cachedDataUri;
  try {
    const buffer = fs.readFileSync(logoPath);
    cachedDataUri = `data:image/png;base64,${buffer.toString('base64')}`;
  } catch {
    cachedDataUri = '';
  }
  return cachedDataUri;
};

export const resolveInvoiceLogoSrc = (logoUrl) => {
  const trimmed = String(logoUrl ?? '').trim();
  return trimmed || getDefaultInvoiceLogoSrc();
};
