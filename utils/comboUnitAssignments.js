/**
 * Merge serial assignments into expanded combo booking lines.
 * comboUnits: [{ product, productUnit }]
 * Lines with qty > 1 are split into qty=1 rows so each serial gets its own rental item.
 */
export const applyComboUnitAssignments = (lines, comboUnits = []) => {
  if (!comboUnits?.length) return lines;

  const pool = new Map();
  for (const row of comboUnits) {
    const pid = row.product?.toString?.() || String(row.product);
    if (!pool.has(pid)) pool.set(pid, []);
    if (row.productUnit) pool.get(pid).push(row.productUnit);
  }

  const result = [];

  for (const line of lines) {
    const pid = line.product?.toString?.() || String(line.product);
    const units = [...(pool.get(pid) || [])];
    const qty = Math.max(1, Number(line.quantity) || 1);

    if (qty === 1) {
      const unit = units.shift() ?? line.productUnit ?? null;
      pool.set(pid, units);
      result.push({ ...line, productUnit: unit });
      continue;
    }

    for (let i = 0; i < qty; i += 1) {
      const unit = units.shift() ?? null;
      result.push({
        ...line,
        quantity: 1,
        productUnit: unit,
      });
    }
    pool.set(pid, units);
  }

  return result;
};
