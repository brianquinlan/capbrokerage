import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MemoryStore, FirestoreStore } from '../src/store.js';
import { MemoryMirror } from '../src/sheets.js';
import { MarketData } from '../src/quotes.js';
import { makeSessionCookie } from '../src/auth.js';
import { demoLegacyTabs } from '../src/demo.js';
import { round2 } from '../src/util.js';
import { MemoryMailer } from '../src/mail.js';
import { config } from '../src/config.js';

let server, base, store, market, mirror, mailer;

const dep = (time, amount) => ({ id: 'D' + time, time, type: 'DEPOSIT', amount, by: 'mom@example.com' });

// Runs against the in-memory store, or against the Firestore emulator when
// FIRESTORE_EMULATOR_HOST is set (npm run test:firestore).
async function makeStore() {
  const users = [
    { email: 'mom@example.com', name: 'Mom', role: 'admin', account: '' },
    { email: 'kid@example.com', name: 'Kid', role: 'child', account: 'Kid' },
    { email: 'sib@example.com', name: 'Sib', role: 'child', account: 'Sib' },
  ];
  const accounts = { Kid: [dep('2026-01-05 10:00:00', 50)], Sib: [dep('2026-01-05 10:00:00', 20)] };
  if (!process.env.FIRESTORE_EMULATOR_HOST) return new MemoryStore({ users, accounts });
  const projectId = 'demo-cap-test';
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  const fs = new FirestoreStore({ projectId });
  for (const u of users) await fs.saveUser(u);
  const { newTx } = await import('../src/trading.js');
  for (const [name, txs] of Object.entries(accounts)) await fs.commit(name, () => txs.map((t) => newTx(t)), { create: true });
  return fs;
}

before(async () => {
  store = await makeStore();
  market = new MarketData('mock');
  market.provider.incomeTable = {}; // no made-up dividends unless a test adds them
  mirror = new MemoryMirror({ legacy: demoLegacyTabs() });
  mailer = new MemoryMailer();
  const app = createApp({ store, market, mirror, mailer });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

const as = (email) => ({ cookie: `cap_session=${makeSessionCookie(email)}`, 'X-CAP': '1', 'content-type': 'application/json' });
const get = (path, email) => fetch(base + path, { headers: email ? as(email) : {} });
const send = (method, path, email, body, extra = {}) => fetch(base + path, { method, headers: { ...(email ? as(email) : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
const post = (path, email, body, extra) => send('POST', path, email, body, extra);
const json = async (p) => (await p).json();

test('requires sign-in', async () => {
  assert.equal((await get('/me')).status, 401);
});

test('people not on the list are rejected', async () => {
  assert.equal((await get('/me', 'stranger@example.com')).status, 403);
});

test('a child sees only their own account', async () => {
  const me = await json(get('/me', 'kid@example.com'));
  assert.deepEqual(me.accounts, ['Kid']);
  assert.equal((await get('/accounts/Kid/portfolio', 'kid@example.com')).status, 200);
  assert.equal((await get('/accounts/Sib/portfolio', 'kid@example.com')).status, 403);
  assert.equal((await post('/accounts/Sib/trades', 'kid@example.com', { side: 'buy', symbol: 'VTI', amount: 5 })).status, 403);
});

test('a parent sees every account', async () => {
  const me = await json(get('/me', 'mom@example.com'));
  assert.equal(me.role, 'admin');
  assert.deepEqual(me.accounts, ['Kid', 'Sib']);
});

test('state-changing requests need the X-CAP header', async () => {
  const res = await fetch(base + '/accounts/Kid/trades', {
    method: 'POST',
    headers: { cookie: as('kid@example.com').cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ side: 'buy', symbol: 'VTI', amount: 5 }),
  });
  assert.equal(res.status, 403);
});

test('buy, then sell everything', async () => {
  let r = await post('/accounts/Kid/trades', 'kid@example.com', { side: 'buy', symbol: 'vti', amount: 20 });
  assert.equal(r.status, 200);
  const { tx } = await r.json();
  assert.equal(tx.type, 'BUY');
  assert.equal(tx.amount, 20);

  let p = await json(get('/accounts/Kid/portfolio', 'kid@example.com'));
  assert.equal(p.cash, 30);
  assert.equal(p.positions[0].symbol, 'VTI');

  r = await post('/accounts/Kid/trades', 'kid@example.com', { side: 'sell', symbol: 'VTI', all: true });
  assert.equal(r.status, 200);
  p = await json(get('/accounts/Kid/portfolio', 'kid@example.com'));
  assert.equal(p.positions.length, 0);
  assert.ok(p.cash > 49.9 && p.cash < 50.1);
});

test("a kid's trade emails them a confirmation, with a blind copy to the parents", async () => {
  const saved = config.mailBcc;
  config.mailBcc = ['mom@example.com'];
  try {
    mailer.sent.length = 0;
    assert.equal((await post('/accounts/Kid/trades', 'kid@example.com', { side: 'buy', symbol: 'VTI', amount: 5 })).status, 200);
    assert.equal(mailer.sent.length, 1);
    const m = mailer.sent[0];
    assert.equal(m.to, 'kid@example.com');
    assert.deepEqual(m.bcc, ['mom@example.com']);
    assert.equal(m.subject, 'Trade confirmation: You bought $5.00 of VTI');
    assert.match(m.html, /Order filled/);
    assert.match(m.html, /Vanguard Total Stock Market/);
    assert.ok(m.attachments.some((a) => a.cid === 'cap-logo') && m.html.includes('cid:cap-logo'));
    assert.match(m.text, /Cash available to invest: +\$45\.00/);

    // A parent trading in the kid's account doesn't send one.
    assert.equal((await post('/accounts/Kid/trades', 'mom@example.com', { side: 'sell', symbol: 'VTI', all: true })).status, 200);
    assert.equal(mailer.sent.length, 1);
  } finally {
    config.mailBcc = saved;
  }
});

test('a failing email never fails the trade', async () => {
  const send = mailer.send;
  mailer.send = async () => {
    throw new Error('SMTP is down');
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal((await post('/accounts/Kid/trades', 'kid@example.com', { side: 'buy', symbol: 'VTI', amount: 1 })).status, 200);
    assert.equal((await post('/accounts/Kid/trades', 'kid@example.com', { side: 'sell', symbol: 'VTI', all: true })).status, 200);
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    mailer.send = send;
    console.error = quiet;
  }
});

test('two buys at once cannot spend the same cash', async () => {
  const results = await Promise.all([1, 2, 3].map(() => post('/accounts/Sib/trades', 'sib@example.com', { side: 'buy', symbol: 'VOO', amount: 8 })));
  const ok = results.filter((r) => r.status === 200).length;
  assert.equal(ok, 2); // $20 cash: only two $8 buys fit
  const p = await json(get('/accounts/Sib/portfolio', 'sib@example.com'));
  assert.equal(p.cash, 4);
  await post('/accounts/Sib/trades', 'sib@example.com', { side: 'sell', symbol: 'VOO', all: true });
});

test('cannot spend more cash than you have', async () => {
  const r = await post('/accounts/Sib/trades', 'sib@example.com', { side: 'buy', symbol: 'VOO', amount: 1000 });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Not enough cash/);
});

test('cannot sell what you do not own; unknown symbols are rejected', async () => {
  assert.equal((await post('/accounts/Sib/trades', 'sib@example.com', { side: 'sell', symbol: 'BND', amount: 1 })).status, 400);
  assert.equal((await post('/accounts/Sib/trades', 'sib@example.com', { side: 'buy', symbol: 'FAKE', amount: 1 })).status, 404);
});

test('selling nearly everything sells everything (no leftover dust)', async () => {
  await post('/accounts/Sib/trades', 'sib@example.com', { side: 'buy', symbol: 'BND', amount: 10 });
  const p = await json(get('/accounts/Sib/portfolio', 'sib@example.com'));
  const r = await post('/accounts/Sib/trades', 'sib@example.com', { side: 'sell', symbol: 'BND', amount: p.positions[0].value });
  assert.equal(r.status, 200);
  assert.equal((await json(get('/accounts/Sib/portfolio', 'sib@example.com'))).positions.length, 0);
});

test('only parents can move cash in and out', async () => {
  assert.equal((await post('/accounts/Kid/transfers', 'kid@example.com', { direction: 'in', amount: 100 })).status, 403);
  assert.equal((await post('/accounts/Kid/transfers', 'mom@example.com', { direction: 'in', amount: 10, note: 'allowance' })).status, 200);
  assert.equal((await post('/accounts/Kid/transfers', 'mom@example.com', { direction: 'out', amount: 100000 })).status, 400);
  const acts = await json(get('/accounts/Kid/activity', 'kid@example.com'));
  assert.equal(acts[0].type, 'DEPOSIT');
  assert.equal(acts[0].note, 'allowance');
  assert.equal(acts[0].byName, 'Mom');
});

test('parents can correct mistakes; corrections need a note', async () => {
  assert.equal((await post('/accounts/Kid/adjustments', 'kid@example.com', { kind: 'cash', cashChange: 5, note: 'x' })).status, 403);
  assert.equal((await post('/accounts/Kid/adjustments', 'mom@example.com', { kind: 'cash', cashChange: 5 })).status, 400);
  const before = await json(get('/accounts/Kid/portfolio', 'mom@example.com'));
  assert.equal((await post('/accounts/Kid/adjustments', 'mom@example.com', { kind: 'cash', cashChange: -1.5, note: 'typo' })).status, 200);
  assert.equal((await post('/accounts/Kid/adjustments', 'mom@example.com', { kind: 'shares', symbol: 'AAPL', sharesChange: 0.1, costChange: 20, note: 'missing gift' })).status, 200);
  assert.equal((await post('/accounts/Kid/adjustments', 'mom@example.com', { kind: 'shares', symbol: 'AAPL', sharesChange: -5, note: 'too many' })).status, 400);
  const after = await json(get('/accounts/Kid/portfolio', 'mom@example.com'));
  assert.equal(after.cash, before.cash - 1.5);
  assert.equal(after.positions.find((p) => p.symbol === 'AAPL').shares, 0.1);
  assert.equal(after.totals.netDeposits, before.totals.netDeposits - 1.5 + 20);
});

test('stock splits are recorded once, automatically', async () => {
  const { recordSplits } = await import('../src/trading.js');
  // Kid has held 0.5 WM since February; WM splits 2-for-1 in June.
  await store.commit('Kid', () => [{ id: 'old', time: '2026-02-01 10:00:00', ts: Date.UTC(2026, 1, 1, 10), day: '2026-02-01', type: 'OPENING', symbol: 'WM', shares: 0.5, price: 200, amount: 100, by: 'mom@example.com' }]);
  market.provider.splitTable = { WM: [{ t: Date.UTC(2026, 5, 1, 13, 30), ratio: 2, label: '2:1' }] };

  const added = await recordSplits({ store, market }, 'Kid', (await store.getAccount('Kid')).snapshot, { force: true });
  assert.equal(added.length, 1);
  assert.equal(added[0].shares, 0.5);
  const again = await recordSplits({ store, market }, 'Kid', (await store.getAccount('Kid')).snapshot, { force: true });
  assert.equal(again.length, 0);

  const p = await json(get('/accounts/Kid/portfolio', 'kid@example.com'));
  const wm = p.positions.find((x) => x.symbol === 'WM');
  assert.equal(wm.shares, 1);
  assert.equal(wm.cost, 100);
  const acts = await json(get('/accounts/Kid/activity', 'kid@example.com'));
  assert.ok(acts.some((a) => a.type === 'SPLIT' && a.ratio === 2 && a.day === '2026-06-01'));

  // A split before the shares were bought doesn't apply.
  market.provider.splitTable = { VOO: [{ t: Date.UTC(2026, 0, 2), ratio: 3, label: '3:1' }] };
  await post('/accounts/Kid/trades', 'kid@example.com', { side: 'buy', symbol: 'VOO', amount: 1 });
  assert.equal((await recordSplits({ store, market }, 'Kid', (await store.getAccount('Kid')).snapshot, { force: true })).length, 0);
  market.provider.splitTable = {};
});

test('dividends, bond interest and capital gains are paid into cash, once', async () => {
  const { recordIncome } = await import('../src/trading.js');
  // Kid has held WM since February: 0.5 shares, 1 share after June's 2-for-1 split.
  const at = (m, d) => Date.UTC(2026, m - 1, d, 13, 30);
  market.cache.map.clear();
  market.provider.splitTable = { WM: [{ t: at(6, 1), ratio: 2, label: '2:1' }] };
  market.provider.incomeTable = {
    WM: {
      dividends: [
        { t: at(1, 15), amount: 0.4 }, // before Kid owned WM
        { t: at(4, 15), amount: 0.4 }, // Yahoo's split-adjusted $0.80 per pre-split share
        { t: at(8, 14), amount: 0.41 },
      ],
      capitalGains: [{ t: at(9, 20), amount: 0.25 }],
    },
    VOO: { dividends: [{ t: at(3, 25), amount: 1.7 }] }, // Kid bought VOO later
  };
  const before = await json(get('/accounts/Kid/portfolio', 'kid@example.com'));
  const added = await recordIncome({ store, market }, 'Kid', { force: true });
  assert.deepEqual(
    added.map((t) => [t.day, t.symbol, t.shares, t.amount]),
    [
      ['2026-04-15', 'WM', 0.5, 0.4],
      ['2026-08-14', 'WM', 1, 0.41],
      ['2026-09-20', 'WM', 1, 0.25],
    ]
  );
  assert.equal((await recordIncome({ store, market }, 'Kid', { force: true })).length, 0);

  const after = await json(get('/accounts/Kid/portfolio', 'kid@example.com'));
  assert.equal(after.cash, round2(before.cash + 1.06));
  assert.equal(after.totals.dividends, round2(before.totals.dividends + 1.06));
  assert.equal(after.totals.netDeposits, before.totals.netDeposits); // income is a gain, not money put in
  const acts = await json(get('/accounts/Kid/activity', 'kid@example.com'));
  const cg = acts.find((a) => a.type === 'DIVIDEND' && a.day === '2026-09-20');
  assert.equal(cg.kind, 'CG');
  assert.equal(cg.price, 0.25);

  // The account check still agrees with the history.
  const { replay, compareSnapshot, toSnapshot } = await import('../src/portfolio.js');
  const acct = await store.getAccount('Kid');
  const replayed = replay(await store.getLedger('Kid', acct));
  assert.deepEqual(compareSnapshot(acct.snapshot, replayed), []);
  assert.deepEqual(toSnapshot(replayed).appliedIncome, acct.snapshot.appliedIncome);
  market.provider.splitTable = {};
  market.provider.incomeTable = {};
  market.cache.map.clear();
});

test('parents manage who can sign in', async () => {
  assert.equal((await post('/users', 'kid@example.com', { email: 'x@example.com', role: 'child', account: 'Kid' })).status, 403);
  assert.equal((await post('/users', 'mom@example.com', { email: 'not-an-email', role: 'child', account: 'Kid' })).status, 400);
  assert.equal((await post('/users', 'mom@example.com', { email: 'New@Example.com', name: 'New', role: 'child', account: 'Newbie' })).status, 200);
  const me = await json(get('/me', 'new@example.com'));
  assert.deepEqual(me.accounts, ['Newbie']);
  assert.ok((await json(get('/me', 'mom@example.com'))).accounts.includes('Newbie'));
  assert.equal((await send('DELETE', '/users/new@example.com', 'mom@example.com')).status, 200);
  assert.equal((await get('/me', 'new@example.com')).status, 403);
});

test('import from the old tabs, then the account checks out', async () => {
  const s = await json(get('/setup', 'mom@example.com'));
  const alex = s.proposals.find((p) => p.account === 'Alex');
  assert.equal(alex.rows.find((r) => r.symbol === 'VTI').cost, 40);
  assert.equal(alex.rows.find((r) => r.originalSymbol === 'INX').symbol, '^GSPC');
  const rows = alex.rows.map((r) => ({ tab: alex.tab, account: alex.account, symbol: r.symbol, shares: r.shares, cost: r.cost }));
  const r = await post('/setup/import', 'mom@example.com', { rows, date: '2026-11-01' });
  assert.equal(r.status, 200);
  const p = await json(get('/accounts/Alex/portfolio', 'mom@example.com'));
  assert.equal(p.positions.length, 7);
  const s2 = await json(get('/setup', 'mom@example.com'));
  assert.ok(s2.proposals.find((x) => x.account === 'Alex').alreadyImported);
  for (const c of s2.checks) assert.deepEqual(c.differences, [], c.account);
});

test('the spreadsheet copy is written after changes', async () => {
  await post('/setup/sync', 'mom@example.com', {});
  assert.ok(mirror.values.Transactions.length > 5);
  assert.equal(mirror.values.Transactions[1][0], 'Date');
  assert.ok(mirror.values.Holdings.some((r) => r[1] === 'TOTAL'));
  assert.ok(mirror.values.People.some((r) => r[0] === 'kid@example.com'));
});

test('parent-only pages are blocked for children', async () => {
  assert.equal((await get('/overview', 'kid@example.com')).status, 403);
  assert.equal((await get('/setup', 'kid@example.com')).status, 403);
  assert.equal((await get('/users', 'kid@example.com')).status, 403);
  assert.equal((await get('/overview', 'mom@example.com')).status, 200);
});

test('developer sign-in is off unless DEV_LOGIN=1', async () => {
  assert.equal((await post('/auth/dev', null, { email: 'mom@example.com' }, { 'X-CAP': '1', 'content-type': 'application/json' })).status, 404);
});

test('history returns a value series', async () => {
  const h = await json(get('/accounts/Kid/history?range=3M', 'kid@example.com'));
  assert.ok(h.points.length > 5);
  assert.ok(h.points.at(-1).live);
});
