// Parent-only setup: people, importing the old spreadsheet tabs, the
// spreadsheet copy, and a consistency check of every account.

import { config } from './config.js';
import { replay, summarize, compareSnapshot, fromSnapshot } from './portfolio.js';
import { newTx } from './trading.js';
import { validateAccountName } from './store.js';
import { HttpError, round2, round8, nowWallClock, normalizeSymbol } from './util.js';

// Names used in the old tabs that aren't Yahoo symbols.
export const SYMBOL_ALIASES = { INX: '^GSPC', SPX: '^GSPC', GOLD: 'GLD' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------- people
export async function saveUser({ store }, body) {
  const email = String(body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const role = body?.role === 'admin' ? 'admin' : 'child';
  const name = String(body?.name || '').trim().slice(0, 60) || email.split('@')[0];
  let account = '';
  if (role === 'child') {
    if (!String(body?.account || '').trim()) throw new HttpError(400, 'Choose or type an account name for this child.');
    account = await store.ensureAccount(validateAccountName(body.account));
    // Use the existing account's exact spelling if it already exists.
    const existing = (await store.listAccounts()).find((a) => a.name.toLowerCase() === account.toLowerCase());
    if (existing) account = existing.name;
  }
  const user = { email, name, role, account };
  await store.saveUser(user);
  return user;
}

export async function deleteUser({ store }, email, me) {
  const e = String(email || '').toLowerCase();
  if (e === me.email && !config.adminEmails.includes(e)) throw new HttpError(400, "You can't remove yourself.");
  await store.deleteUser(e);
}

// ---------------------------------------------------------------- status
export async function getSetupStatus({ store, market, mirror }) {
  const users = await store.listUsers({ fresh: true });
  const accounts = await store.listAccounts();

  const checks = [];
  for (const a of accounts) {
    const ledger = await store.getLedger(a.name, a);
    const replayed = replay(ledger);
    const diffs = compareSnapshot(a.snapshot, replayed);
    checks.push({ account: a.name, transactions: ledger.length, warnings: replayed.warnings, differences: diffs });
  }

  let sheet = null;
  let proposals = [];
  if (mirror) {
    sheet = await mirror.status();
    if (sheet.connected) {
      const legacy = await mirror.readLegacyTabs(SYMBOL_ALIASES).catch(() => []);
      const symbols = new Set();
      for (const t of legacy) for (const h of t.holdings) symbols.add(SYMBOL_ALIASES[h.symbol.toUpperCase()] || h.symbol.toUpperCase());
      const quotes = await market.getQuotesSafe([...symbols].filter((s) => /^[A-Z0-9^][A-Z0-9.\-=^]*$/.test(s)));
      const imported = new Set();
      for (const a of accounts) {
        const ledger = await store.getLedger(a.name, a);
        if (ledger.some((t) => t.type === 'OPENING')) imported.add(a.name.toLowerCase());
      }
      proposals = legacy.map((t) => ({
        tab: t.tab,
        account: t.account,
        alreadyImported: imported.has(t.account.toLowerCase()),
        firstDate: t.firstDate || null,
        rows: t.holdings
          .filter((h) => h.shares > 0)
          .map((h) => {
            const symbol = SYMBOL_ALIASES[h.symbol.toUpperCase()] || h.symbol.toUpperCase();
            const q = quotes[symbol];
            const fromHistory = t.costs?.[symbol] > 0 ? t.costs[symbol] : null;
            const fromPrice = h.price != null ? round2(h.shares * h.price) : null;
            return {
              originalSymbol: h.symbol,
              symbol,
              shares: h.shares,
              // Cost basis: dollars put in according to the history column if we
              // can tell, otherwise shares x the price shown in the old tab.
              cost: fromHistory ?? fromPrice,
              costSource: fromHistory != null ? 'history' : fromPrice != null ? 'price' : null,
              found: Boolean(q),
              name: q?.name || null,
              livePrice: q?.price ?? null,
            };
          }),
      }));
      // Splits since the old history began: share counts typed in before a
      // split need to be multiplied by the split ratio.
      for (const p of proposals) {
        const since = p.firstDate ? Date.parse(p.firstDate) : Date.now() - 366 * 86400000;
        await Promise.all(p.rows.map(async (r) => (r.splits = r.found ? await market.splits(r.symbol, since) : [])));
      }
    }
  }

  return {
    store: config.store,
    quotes: config.quotes,
    envAdmins: config.adminEmails,
    users: users.sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'admin' ? -1 : 1)),
    accounts: accounts.map((a) => a.name).sort(),
    checks,
    sheet,
    proposals,
  };
}

// ---------------------------------------------------------------- import
// rows: [{ tab, account, symbol, shares, cost }]
export async function importOpeningBalances({ store }, { user, rows, date }) {
  if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(400, 'Nothing to import.');
  if (rows.length > 200) throw new HttpError(400, 'Too many rows.');
  const time = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date} 09:00:00` : nowWallClock(config.timezone);
  const byAccount = new Map();
  for (const r of rows) {
    const account = validateAccountName(r.account);
    const shares = Number(r.shares);
    const cost = Number(r.cost);
    if (!(shares > 0)) throw new HttpError(400, `Shares must be more than 0 (${r.symbol}).`);
    if (!(cost >= 0)) throw new HttpError(400, `Cost must be 0 or more (${r.symbol}).`);
    const tx = newTx({
      time,
      type: 'OPENING',
      symbol: normalizeSymbol(r.symbol),
      shares: round8(shares),
      price: cost / shares,
      amount: round2(cost),
      by: user.email,
      note: `Imported from the old "${String(r.tab || account).trim()}" tab`,
    });
    if (!byAccount.has(account.toLowerCase())) byAccount.set(account.toLowerCase(), { account, txs: [] });
    byAccount.get(account.toLowerCase()).txs.push(tx);
  }
  let imported = 0;
  for (const { account, txs } of byAccount.values()) {
    await store.commit(account, () => txs, { create: true });
    imported += txs.length;
  }
  return { imported, accounts: byAccount.size };
}

export async function rebuildAccount({ store }, account) {
  return store.commit(account, () => [], { rebuild: true });
}

// ---------------------------------------------------------------- spreadsheet copy
export async function buildMirrorData({ store, market }) {
  const users = await store.listUsers({ fresh: true });
  const accounts = await store.listAccounts();
  const symbols = accounts.flatMap((a) => (a.snapshot.positions || []).map((p) => p.symbol));
  const quotes = await market.getQuotesSafe(symbols);
  const out = [];
  for (const a of accounts.sort((x, y) => x.name.localeCompare(y.name))) {
    out.push({ name: a.name, txs: await store.getLedger(a.name, a), summary: summarize(fromSnapshot(a.snapshot), quotes) });
  }
  const adminRows = config.adminEmails.filter((e) => !users.some((u) => u.email === e)).map((e) => ({ email: e, name: '(from ADMIN_EMAILS)', role: 'admin', account: '' }));
  return { updated: nowWallClock(config.timezone), users: [...adminRows, ...users], accounts: out };
}

let pending = null;
// Debounced and best-effort: a failure here never affects a trade.
export function scheduleMirror(ctx, delay = 2000) {
  if (!ctx.mirror) return;
  if (pending) clearTimeout(pending);
  pending = setTimeout(async () => {
    pending = null;
    try {
      await ctx.mirror.write(await buildMirrorData(ctx));
    } catch (err) {
      console.error('Spreadsheet copy failed:', err.message);
    }
  }, delay);
}

export async function syncMirrorNow(ctx) {
  if (!ctx.mirror) throw new HttpError(400, 'No spreadsheet is configured (SPREADSHEET_ID).');
  await ctx.mirror.write(await buildMirrorData(ctx));
}
