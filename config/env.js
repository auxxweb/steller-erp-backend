import dotenv from 'dotenv';

dotenv.config();

// Day boundaries (attendance "today", dashboards, period filters) use the server's local
// time. Pin it to the business timezone so results don't depend on where it's hosted.
if (!process.env.TZ) {
  process.env.TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';
}

const required = ['MONGODB_URI', 'JWT_SECRET', 'JWT_REFRESH_SECRET'];

const missing = required.filter((key) => !process.env[key]);

if (missing.length > 0 && process.env.NODE_ENV !== 'test') {
  console.warn(`[env] Missing recommended variables: ${missing.join(', ')}`);
}

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongodbUri: process.env.MONGODB_URI,
  appUrl: process.env.APP_URL || 'http://localhost:5173',

  jwtSecret: process.env.JWT_SECRET || 'dev-only-access-secret-change-me',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || 'dev-only-refresh-secret-change-me',
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  jwtResetExpiresIn: process.env.JWT_RESET_EXPIRES_IN || '1h',

  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  /** When true, allows any https://<user>.github.io origin (GitHub Pages). */
  corsAllowGithubPages: process.env.CORS_ALLOW_GITHUB_PAGES === 'true',
  bcryptSaltRounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 12,

  /** Express "trust proxy" (number of hops, or true/false). Unset = Express default. */
  trustProxy: (() => {
    const raw = process.env.TRUST_PROXY?.trim();
    if (!raw) return undefined;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return Number.isNaN(Number(raw)) ? raw : Number(raw);
  })(),

  passwordResetExpiresMs: Number(process.env.PASSWORD_RESET_EXPIRES_MS) || 60 * 60 * 1000,

  /** Business timezone for day boundaries (attendance, dashboards, reports). */
  appTimezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',

  smtp: {
    host: process.env.SMTP_HOST?.trim() || '',
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER?.trim() || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || 'no-reply@localhost',
  },

  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME,
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY,
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET,
};

export default env;
