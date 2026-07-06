import fs from 'fs';

const HEADER = [
  'id',
  'qrCode',
  'productName',
  'category',
  'brand',
  'modelNumber',
  'serialNumber',
  'rentalPrice',
];

const normalizeCategoryName = (name) => {
  const trimmed = name.trim();
  if (/^acessories$/i.test(trimmed)) return 'Accessories';
  return trimmed;
};

const normalizeAssetId = (id) => {
  let value = (id || '').trim().toUpperCase();
  if (value.startsWith('STKR-')) value = `STLR-${value.slice(5)}`;
  return value;
};

/**
 * Parse tab-separated inventory export into row objects.
 */
export const parseInventoryTsv = (content) => {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const header = lines[0].split('\t').map((h) => h.trim());
  const hasHeader = HEADER.every((col, i) => header[i]?.toLowerCase() === col.toLowerCase());
  const start = hasHeader ? 1 : 0;

  const rows = [];
  for (let i = start; i < lines.length; i += 1) {
    const parts = lines[i].split('\t').map((p) => p.trim());
    if (parts.length < 6) continue;

    let id;
    let qrCode;
    let productName;
    let category;
    let brand;
    let modelNumber;
    let manufacturerSerial;
    let rentalPrice;

    if (parts.length >= 8) {
      [id, qrCode, productName, category, brand, modelNumber, manufacturerSerial, rentalPrice] =
        parts;
    } else {
      [id, productName, category, brand, modelNumber, rentalPrice] = parts;
      qrCode = id;
      manufacturerSerial = '';
    }

    const unitCode = normalizeAssetId(qrCode || id);
    const mfgSerial = String(manufacturerSerial || '').trim();

    rows.push({
      id: unitCode,
      qrCode: unitCode,
      unitCode,
      manufacturerSerial: mfgSerial,
      productName: productName.trim(),
      category: normalizeCategoryName(category),
      brand: brand.trim(),
      modelNumber: modelNumber.trim(),
      /** @deprecated use unitCode — kept for callers expecting serialNumber column */
      serialNumber: mfgSerial,
      rentalPrice: Number(String(rentalPrice).replace(/[^\d.]/g, '')) || 0,
      rowIndex: i,
    });
  }

  return rows;
};

export const readInventoryTsvFile = (filePath) => {
  const content = fs.readFileSync(filePath, 'utf8');
  return parseInventoryTsv(content);
};

export default parseInventoryTsv;
