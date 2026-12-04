// Central configuration, read from environment variables.
// See .env.example for descriptions of each setting.

const list = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const isCloudRun = Boolean(process.env.K_SERVICE);

export const config = {
  port: Number(process.env.PORT || 8080),
  isCloudRun,
  production: process.env.NODE_ENV === 'production' || isCloudRun,

  // "firestore" (the real data) or "memory" (local demo data, nothing saved).
  store: process.env.STORE || 'firestore',
  // Optional: a named Firestore database instead of "(default)".
  firestoreDatabase: process.env.FIRESTORE_DATABASE || '',

  // Google Sheet that gets a read-only copy of everything (optional), and
  // whose old per-child tabs can be imported once.
  spreadsheetId: process.env.SPREADSHEET_ID || '',

  // "yahoo" (live prices) or "mock" (made-up prices for offline development).
  quotes: process.env.QUOTES || 'yahoo',

  // OAuth Web Client ID used for "Sign in with Google".
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',

  // Emails that are always allowed in as admins, even before anyone is added on the Setup page.
  adminEmails: list(process.env.ADMIN_EMAILS).map((e) => e.toLowerCase()),

  // Secret used to sign the login cookie. Must be set in production.
  sessionSecret: process.env.SESSION_SECRET || '',
  sessionDays: Number(process.env.SESSION_DAYS || 14),

  // Local development only: show a "sign in as..." picker instead of Google.
  // Never active on Cloud Run.
  devLogin: process.env.DEV_LOGIN === '1' && !isCloudRun,

  // Time zone used when writing dates into the spreadsheet.
  timezone: process.env.APP_TIMEZONE || 'America/Los_Angeles',

  // Which kinds of securities can be bought. Selling is always allowed.
  allowedTypes: list(process.env.ALLOWED_TYPES || 'EQUITY,ETF,MUTUALFUND,INDEX').map((t) =>
    t.toUpperCase()
  ),

  minTrade: Number(process.env.MIN_TRADE || 0.01),

  // Trade confirmation emails (sent when a kid buys or sells). Off unless SMTP_HOST is set.
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 465),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  // Who the email is from: an address, or "Name <address>". Defaults to SMTP_USER.
  mailFrom: process.env.MAIL_FROM || '',
  // Who gets a blind copy of every confirmation. Defaults to ADMIN_EMAILS.
  mailBcc: list(process.env.MAIL_BCC || process.env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
};

export function validateConfig() {
  const problems = [];
  if (config.production && !config.sessionSecret) problems.push('SESSION_SECRET is not set');
  if (config.production && config.adminEmails.length === 0) problems.push('ADMIN_EMAILS is not set');
  if (config.production && config.quotes === 'mock') problems.push('QUOTES=mock is not allowed in production');
  if (config.production && config.store === 'memory') problems.push('STORE=memory is not allowed in production');
  return problems;
}

// Not fatal, but worth logging.
export function configWarnings() {
  const w = [];
  if (!config.googleClientId && !config.devLogin) w.push('GOOGLE_CLIENT_ID is not set, so nobody can sign in yet');
  if (!config.spreadsheetId && config.store !== 'memory') w.push('SPREADSHEET_ID is not set, so no spreadsheet copy will be kept');
  if (!config.smtp.host && config.store !== 'memory') w.push('SMTP_HOST is not set, so trade confirmation emails are off');
  if (config.smtp.host && !(config.mailFrom || config.smtp.user)) w.push('Set MAIL_FROM or SMTP_USER so trade confirmation emails have a From address');
  return w;
}
