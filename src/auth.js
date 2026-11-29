// Sign-in with Google, the email allowlist, and the login cookie.
//
// Flow: the browser shows Google's "Sign in with Google" button. Google hands
// the browser a signed ID token, which we send to POST /api/auth/google. The
// server verifies the token with Google's public keys, checks the email is on
// the allowlist (People in Firestore + ADMIN_EMAILS), and sets an HMAC-signed cookie.
// The allowlist is checked again on every request, so removing someone from
// the People list locks them out right away.

import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { config } from './config.js';
import { HttpError } from './util.js';

const COOKIE = 'cap_session';
const secret = config.sessionSecret || crypto.randomBytes(32).toString('hex'); // dev: new secret per start

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

export function makeSessionCookie(email) {
  const payload = b64(JSON.stringify({ e: email, x: Date.now() + config.sessionDays * 86400000 }));
  return `${payload}.${sign(payload)}`;
}

export function readSession(req) {
  const raw = parseCookies(req.headers.cookie || '')[COOKIE];
  if (!raw) return null;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.e || Date.now() > data.x) return null;
    return { email: data.e };
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setSessionCookie(res, email) {
  res.cookie(COOKIE, makeSessionCookie(email), {
    httpOnly: true,
    secure: config.production,
    sameSite: 'lax',
    maxAge: config.sessionDays * 86400000,
    path: '/',
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { path: '/' });
}

const oauth = new OAuth2Client();

export async function verifyGoogleCredential(credential) {
  if (!config.googleClientId) throw new HttpError(500, 'GOOGLE_CLIENT_ID is not configured.');
  let ticket;
  try {
    ticket = await oauth.verifyIdToken({ idToken: credential, audience: config.googleClientId });
  } catch {
    throw new HttpError(401, 'Google sign-in could not be verified. Please try again.');
  }
  const p = ticket.getPayload();
  if (!p?.email || !p.email_verified) throw new HttpError(401, 'Your Google account email is not verified.');
  return { email: p.email.toLowerCase(), name: p.name, picture: p.picture };
}

// Who is allowed in, and what they can see.
export class Directory {
  constructor(store) {
    this.store = store;
  }

  async allAccounts() {
    const names = new Map();
    for (const a of await this.store.listAccounts()) names.set(a.name.toLowerCase(), a.name);
    for (const u of await this.store.listUsers()) if (u.account && !names.has(u.account.toLowerCase())) names.set(u.account.toLowerCase(), u.account);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }

  // Returns null if the email is not allowed.
  async lookup(email) {
    const e = String(email || '').toLowerCase();
    const users = await this.store.listUsers();
    const row = users.find((u) => u.email === e);
    const envAdmin = config.adminEmails.includes(e);
    if (!row && !envAdmin) return null;
    const role = envAdmin || row?.role === 'admin' ? 'admin' : 'child';
    const accounts = role === 'admin' ? await this.allAccounts() : row.account ? [row.account] : [];
    return { email: e, name: row?.name || e.split('@')[0], role, accounts };
  }
}

export function canonicalAccount(user, account) {
  const a = String(account || '').trim().toLowerCase();
  const match = user.accounts.find((x) => x.toLowerCase() === a);
  if (!match) throw new HttpError(403, "You don't have access to that account.");
  return match;
}
