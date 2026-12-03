/**
 * App-wide display format: dates as dd/mm/yyyy, times as h:mm AM/PM (no seconds).
 * process.env.TZ is pinned to the business timezone in config/env.js, so local
 * getters give business-local values regardless of where the server runs.
 */
const pad = (n) => String(n).padStart(2, '0');

const toDate = (value) => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const formatDisplayDate = (value, fallback = '—') => {
  const d = toDate(value);
  if (!d) return fallback;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

export const formatDisplayTime = (value, fallback = '—') => {
  const d = toDate(value);
  if (!d) return fallback;
  const h = d.getHours();
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
};

export const formatDisplayDateTime = (value, fallback = '—') => {
  const d = toDate(value);
  if (!d) return fallback;
  return `${formatDisplayDate(d)}, ${formatDisplayTime(d)}`;
};
