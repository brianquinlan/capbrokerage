// CAP Brokerage web server.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, validateConfig, configWarnings } from './config.js';
import { FirestoreStore } from './store.js';
import { SheetsMirror } from './sheets.js';
import { MarketData, SYMBOL_RANGES } from './quotes.js';
import { Directory, readSession, setSessionCookie, clearSessionCookie, verifyGoogleCredential, canonicalAccount } from './auth.js';
import { summarize, fromSnapshot, rangeStart, valueHistory, RANGES } from './portfolio.js';
import { placeTrade, transferCash, adjustAccount, recordSplits, recordIncome } from './trading.js';
import { getSetupStatus, importOpeningBalances, rebuildAccount, saveUser, deleteUser, scheduleMirror, syncMirrorNow } from './setup.js';
import { HttpError, normalizeSymbol, dayOf, wallToMs, nowWallClock } from './util.js';
import { demoStore, demoMirror } from './demo.js';
import { createMailer, sendTradeConfirmation, MemoryMailer } from './mail.js';
import { LOGO_CID } from './confirmation.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// mailer: pass null to turn emails off.
export function createApp({ store, market, mirror, mailer } = {}) {
  const demo = config.store === 'memory';
  store ??= demo ? demoStore() : new FirestoreStore({ databaseId: config.firestoreDatabase || undefined });
  mirror ??= demo ? demoMirror() : config.spreadsheetId ? new SheetsMirror(config.spreadsheetId) : null;
  market ??= new MarketData(config.quotes);
  if (mailer === undefined) mailer = createMailer({ demo });
  const directory = new Directory(store);
  const ctx = { store, market, mirror, directory };
  const changed = () => scheduleMirror(ctx);

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50kb' }));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      // Needed for the Google sign-in popup.
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    });
    next();
  });

  app.get('/healthz', (req, res) => res.send('ok'));

  // Local development: shows the latest email that would have been sent (?n= for older ones).
  if ((demo || config.devLogin) && mailer instanceof MemoryMailer) {
    app.get('/dev/email', (req, res) => {
      const n = req.query.n != null ? Number(req.query.n) : mailer.sent.length - 1;
      const m = mailer.sent[n];
      if (!m) return res.type('text').send('No emails yet. Sign in as a kid, buy or sell something, then reload this page.');
      const logo = m.attachments.find((a) => a.cid === LOGO_CID);
      const esc = (v) => String(v).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
      const from = typeof m.from === 'string' ? m.from : `${m.from.name} <${m.from.address || 'set MAIL_FROM or SMTP_USER'}>`;
      const older = n > 0 ? ` · <a href="/dev/email?n=${n - 1}">older</a>` : '';
      const info = `<div style="font:13px/1.6 ui-monospace,monospace;background:#fff8d6;border-bottom:1px solid #e6d98a;padding:10px 16px;">
        <b>Not sent (dev preview ${n + 1} of ${mailer.sent.length}${older})</b><br>From: ${esc(from)}<br>To: ${esc(m.to)}<br>Bcc: ${esc([].concat(m.bcc || []).join(', ') || '(none)')}<br>Subject: ${esc(m.subject)}</div>`;
      res.send(m.html.replace(/<body[^>]*>/, (body) => body + info).replace(`cid:${LOGO_CID}`, `data:image/png;base64,${logo.content.toString('base64')}`));
    });
  }
  app.use(express.static(path.join(here, '..', 'public'), { maxAge: config.production ? '10m' : 0 }));

  const api = express.Router();

  // Simple CSRF protection: browsers can't add custom headers cross-site
  // without CORS permission, and the cookie is SameSite=Lax.
  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.get('X-CAP') !== '1') return next(new HttpError(403, 'Missing request header.'));
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ---------- Sign in ----------
  api.get('/config', (req, res) => {
    res.json({ googleClientId: config.googleClientId, devLogin: config.devLogin, demo, mockQuotes: config.quotes === 'mock' });
  });

  api.post('/auth/google', async (req, res) => {
    const g = await verifyGoogleCredential(String(req.body?.credential || ''));
    const user = await directory.lookup(g.email);
    if (!user) throw new HttpError(403, `${g.email} isn't on the list of people who can use CAP Brokerage. Ask a parent to add you.`);
    setSessionCookie(res, user.email);
    res.json({ ok: true });
  });

  api.get('/auth/dev-users', async (req, res) => {
    if (!config.devLogin) throw new HttpError(404, 'Not found');
    const users = await store.listUsers();
    const extra = config.adminEmails.filter((e) => !users.some((u) => u.email === e)).map((e) => ({ email: e, name: e, role: 'admin' }));
    res.json([...extra, ...users]);
  });

  api.post('/auth/dev', async (req, res) => {
    if (!config.devLogin) throw new HttpError(404, 'Not found');
    const user = await directory.lookup(req.body?.email);
    if (!user) throw new HttpError(403, 'Not on the allowlist.');
    setSessionCookie(res, user.email);
    res.json({ ok: true });
  });

  api.post('/auth/logout', (req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // ---------- Everything below requires a signed-in, allowlisted user ----------
  api.use(async (req, res, next) => {
    const s = readSession(req);
    if (!s) return next(new HttpError(401, 'Please sign in.'));
    const user = await directory.lookup(s.email);
    if (!user) {
      clearSessionCookie(res);
      return next(new HttpError(403, 'Your access has been removed.'));
    }
    req.user = user;
    next();
  });

  const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : next(new HttpError(403, 'Parents only.')));

  api.param('account', (req, res, next, value) => {
    req.account = canonicalAccount(req.user, value);
    next();
  });

  api.get('/me', (req, res) => res.json(req.user));

  async function portfolioFor(name) {
    let acct = await store.getAccount(name);
    if (acct) {
      // Splits first, so dividends are paid on the right number of shares.
      const splits = await recordSplits(ctx, acct.name, acct.snapshot);
      const income = await recordIncome(ctx, acct.name);
      if (splits.length || income.length) {
        acct = await store.getAccount(name);
        changed();
      }
    }
    const state = fromSnapshot(acct?.snapshot);
    const quotes = await market.getQuotesSafe([...state.positions.keys()]);
    return { acct, state, summary: summarize(state, quotes) };
  }

  api.get('/accounts/:account/portfolio', async (req, res) => {
    const { summary } = await portfolioFor(req.account);
    res.json({ account: req.account, ...summary, asOf: new Date().toISOString() });
  });

  api.get('/accounts/:account/history', async (req, res) => {
    const range = Object.hasOwn(RANGES, req.query.range) ? req.query.range : '1M';
    const { acct, summary } = await portfolioFor(req.account);
    const txs = acct ? await store.getLedger(acct.name, acct) : [];
    const start = rangeStart(range, txs, wallToMs(nowWallClock(config.timezone)));
    const symbols = [...new Set(txs.filter((t) => t.symbol).map((t) => t.symbol))];
    const interval = Date.now() - start > 2 * 366 * 86400000 ? '1wk' : '1d';
    const closes = {};
    await Promise.all(
      symbols.map(async (s) => {
        const pts = await market.chart(s, start - 7 * 86400000, interval);
        closes[s] = pts.map((p) => ({ day: dayOf(p.t), close: p.close }));
      })
    );
    const today = dayOf(wallToMs(nowWallClock(config.timezone)));
    res.json({ range, points: valueHistory(txs, start, closes, { value: summary.totals.value }, today) });
  });

  api.get('/accounts/:account/activity', async (req, res) => {
    const users = await store.listUsers();
    const names = Object.fromEntries(users.map((u) => [u.email, u.name]));
    const acct = await store.getAccount(req.account);
    const txs = acct ? [...(await store.getLedger(acct.name, acct))].reverse() : [];
    res.json(
      txs.map((t) => ({
        id: t.id,
        time: t.time,
        day: t.day,
        type: t.type,
        symbol: t.symbol,
        shares: t.shares,
        price: t.price,
        amount: t.amount,
        cost: t.cost || 0,
        ratio: t.ratio || null,
        kind: t.incomeKey ? t.incomeKey.split(':').pop() : null,
        note: t.note,
        by: t.by,
        byName: t.by === 'automatic' ? '' : names[t.by] || (t.by ? t.by.split('@')[0] : ''),
      }))
    );
  });

  api.post('/accounts/:account/trades', async (req, res) => {
    const { side, symbol, amount, all } = req.body || {};
    const { snapshot, ...result } = await placeTrade({ store, market, user: req.user, account: req.account, side, symbol, amount, all: Boolean(all) });
    changed();
    // Kids get a confirmation email for each trade they make (parents get a blind copy).
    if (req.user.role === 'child') {
      sendTradeConfirmation(mailer, { user: req.user, account: req.account, tx: result.tx, quote: result.quote, snapshot, appUrl: `${req.protocol}://${req.get('host')}` });
    }
    res.json(result);
  });

  api.post('/accounts/:account/transfers', adminOnly, async (req, res) => {
    const { direction, amount, note } = req.body || {};
    const result = await transferCash({ store, user: req.user, account: req.account, direction, amount, note });
    changed();
    res.json(result);
  });

  api.post('/accounts/:account/adjustments', adminOnly, async (req, res) => {
    const result = await adjustAccount({ store, user: req.user, account: req.account, ...(req.body || {}) });
    changed();
    res.json(result);
  });

  api.get('/overview', adminOnly, async (req, res) => {
    const out = [];
    for (const account of req.user.accounts) {
      const { summary } = await portfolioFor(account);
      out.push({ account, cash: summary.cash, totals: summary.totals, positions: summary.positions.length });
    }
    res.json(out);
  });

  // ---------- Market data ----------
  api.get('/search', async (req, res) => {
    const results = await market.search(req.query.q);
    // Only US-listed securities of the allowed kinds (foreign listings have suffixes like .MX or .TO).
    res.json(results.filter((r) => !/\.[A-Z]{1,3}$/.test(r.symbol) && config.allowedTypes.includes(String(r.quoteType || '').toUpperCase())));
  });

  api.get('/quote/:symbol', async (req, res) => {
    const q = await market.getQuote(req.params.symbol);
    res.json({ ...q, tradable: !q.quoteType || config.allowedTypes.includes(q.quoteType), usd: (q.currency || 'USD') === 'USD' });
  });

  const nyDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(t));
  api.get('/chart/:symbol', async (req, res) => {
    const sym = normalizeSymbol(req.params.symbol);
    const range = Object.hasOwn(SYMBOL_RANGES, req.query.range) ? req.query.range : '1D';
    const cfg = SYMBOL_RANGES[range];
    let points = await market.chart(sym, Date.now() - cfg.days * 86400000, cfg.interval);
    let baseline = points[0]?.close ?? null;
    if (cfg.lastSessionOnly && points.length) {
      const last = nyDay(points[points.length - 1].t);
      points = points.filter((p) => nyDay(p.t) === last);
      const q = await market.getQuotesSafe([sym]);
      baseline = q[sym]?.previousClose ?? points[0]?.close ?? null;
    }
    res.json({ symbol: sym, range, intraday: !['1d', '1wk'].includes(cfg.interval), points, baseline });
  });

  // ---------- Parents: people & setup ----------
  api.get('/users', adminOnly, async (req, res) => res.json(await store.listUsers({ fresh: true })));
  api.post('/users', adminOnly, async (req, res) => {
    const user = await saveUser(ctx, req.body);
    changed();
    res.json(user);
  });
  api.delete('/users/:email', adminOnly, async (req, res) => {
    await deleteUser(ctx, req.params.email, req.user);
    changed();
    res.json({ ok: true });
  });

  api.get('/setup', adminOnly, async (req, res) => res.json(await getSetupStatus(ctx)));
  api.post('/setup/import', adminOnly, async (req, res) => {
    const r = await importOpeningBalances(ctx, { user: req.user, rows: req.body?.rows, date: req.body?.date });
    changed();
    res.json(r);
  });
  api.post('/setup/rebuild', adminOnly, async (req, res) => {
    const account = canonicalAccount(req.user, req.body?.account);
    await rebuildAccount(ctx, account);
    changed();
    res.json({ ok: true });
  });
  api.post('/setup/sync', adminOnly, async (req, res) => {
    await syncMirrorNow(ctx);
    res.json({ ok: true });
  });

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // Errors -> JSON
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.status && err.status < 600 && err.status !== 500) return res.status(err.status).json({ error: err.message });
    console.error(err);
    const msg = err.message || '';
    let error = 'Something went wrong. Please try again.';
    if (/PERMISSION_DENIED|permission/i.test(msg)) error = "The app doesn't have permission to use Firestore. Check the service account's roles (see README).";
    else if (/NOT_FOUND.*database|database.*does not exist/i.test(msg)) error = 'The Firestore database has not been created yet (see README).';
    res.status(500).json({ error });
  });

  return app;
}

export function start() {
  const problems = validateConfig();
  if (problems.length) {
    console.error('Configuration problems:\n - ' + problems.join('\n - '));
    if (config.production) process.exit(1);
  }
  for (const w of configWarnings()) console.warn('Warning: ' + w);
  createApp().listen(config.port, () => {
    console.log(`CAP Brokerage listening on http://localhost:${config.port} (store=${config.store}, quotes=${config.quotes}${config.devLogin ? ', dev login on' : ''})`);
  });
}

// Start when run directly (node src/server.js)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
