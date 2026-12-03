import AppError from '../utils/AppError.js';

/**
 * Minimal in-memory rate limiting (single API instance). Counters reset after
 * `windowMs`. For multiple instances, replace the Map with a shared store.
 */
const createStore = () => {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, 60 * 1000).unref();

  return {
    get(key) {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= Date.now()) return null;
      return entry;
    },
    increment(key, windowMs) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        const fresh = { count: 1, resetAt: now + windowMs };
        hits.set(key, fresh);
        return fresh;
      }
      entry.count += 1;
      return entry;
    },
    reset(key) {
      hits.delete(key);
    },
  };
};

const retryAfterError = (entry, message) => {
  const seconds = Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  const err = new AppError(`${message} Try again in ${minutes} minute(s).`, 429);
  err.retryAfter = seconds;
  return err;
};

/** Limit every request from one IP to `max` per window. */
export const ipRateLimit = ({ windowMs = 15 * 60 * 1000, max = 100, message } = {}) => {
  const store = createStore();
  return (req, res, next) => {
    const entry = store.increment(`ip:${req.ip}`, windowMs);
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - Date.now()) / 1000)));
      return next(retryAfterError(entry, message || 'Too many requests.'));
    }
    return next();
  };
};

/**
 * Count only failed logins per (IP + email). Successful login clears the counter.
 */
export const loginFailureLimit = ({ windowMs = 15 * 60 * 1000, maxFailures = 10 } = {}) => {
  const store = createStore();
  return (req, res, next) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const key = `login:${req.ip}:${email}`;
    const entry = store.get(key);
    if (entry && entry.count >= maxFailures) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - Date.now()) / 1000)));
      return next(retryAfterError(entry, 'Too many failed sign-in attempts.'));
    }

    res.on('finish', () => {
      if (res.statusCode === 401) store.increment(key, windowMs);
      else if (res.statusCode < 400) store.reset(key);
    });
    return next();
  };
};
