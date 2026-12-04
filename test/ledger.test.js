import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay, summarize, valueHistory, toSnapshot, fromSnapshot, compareSnapshot } from '../src/portfolio.js';
import { parseLegacyTab, buildMirrorValues } from '../src/sheets.js';
import { wallToMs, dayOf } from '../src/util.js';

let seq = 0;
const tx = (time, type, symbol, shares, price, amount, extra = {}) => {
  const ts = wallToMs(time);
  return { seq: ++seq, id: 'x' + seq, ts, time, day: dayOf(ts), type, symbol, shares, price, amount, by: '', note: '', ...extra };
};

test('replay: deposits, buys and average-cost sells', () => {
  const s = replay([
    tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 100),
    tx('2026-01-02 10:00:00', 'BUY', 'VTI', 0.1, 300, 30),
    tx('2026-01-03 10:00:00', 'BUY', 'VTI', 0.1, 500, 50),
    tx('2026-01-04 10:00:00', 'SELL', 'VTI', 0.1, 600, 60),
  ]);
  assert.equal(s.cash, 80);
  const p = s.positions.get('VTI');
  assert.ok(Math.abs(p.shares - 0.1) < 1e-12);
  assert.ok(Math.abs(p.cost - 40) < 1e-9); // average cost 400/share
  assert.ok(Math.abs(s.realized - 20) < 1e-9);
  assert.equal(s.netDeposits, 100);
  assert.equal(p.since, '2026-01-02');
  assert.deepEqual(s.warnings, []);
});

test('replay: opening shares count as money put in; overselling is flagged', () => {
  const s = replay([tx('2026-01-01 10:00:00', 'OPENING', 'GOOG', 0.1, 272.44, 27.24), tx('2026-01-02 10:00:00', 'SELL', 'GOOG', 0.2, 300, 60)]);
  assert.equal(s.netDeposits, 27.24);
  assert.equal(s.positions.size, 0);
  assert.equal(s.warnings.length, 1);
});

test('SPLIT adds shares and keeps the cost basis', () => {
  const s = replay([
    tx('2025-12-10 09:00:00', 'DEPOSIT', '', 0, 0, 20),
    tx('2025-12-10 10:00:00', 'BUY', 'VGT', 0.0131, 763.36, 10),
    tx('2026-04-21 06:00:00', 'SPLIT', 'VGT', 0.0917, 0, 0, { ratio: 8, splitKey: 'VGT:2026-04-21' }),
  ]);
  const p = s.positions.get('VGT');
  assert.ok(Math.abs(p.shares - 0.1048) < 1e-12);
  assert.equal(p.cost, 10);
  assert.ok(s.appliedSplits.has('VGT:2026-04-21'));
  assert.equal(s.cash, 10);
});

test('ADJUST corrects cash or shares without counting as a gain', () => {
  const s = replay([
    tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 10),
    tx('2026-01-02 10:00:00', 'ADJUST', '', 0, 0, -2.5),
    tx('2026-01-03 10:00:00', 'ADJUST', 'VTI', 0.05, 0, 0, { cost: 15 }),
  ]);
  assert.equal(s.cash, 7.5);
  assert.equal(s.netDeposits, 22.5);
  assert.equal(s.positions.get('VTI').cost, 15);
  const sum = summarize(s, { VTI: { price: 300, change: 0 } });
  assert.equal(sum.totals.allTimeGain, 0);
});

test('snapshot round-trips and matches a replay', () => {
  const txs = [tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 50), tx('2026-01-02 10:00:00', 'BUY', 'AAA', 1, 40, 40)];
  const s = replay(txs);
  const snap = toSnapshot(s);
  const back = fromSnapshot(snap);
  assert.equal(back.cash, 10);
  assert.equal(back.positions.get('AAA').shares, 1);
  assert.deepEqual(compareSnapshot(snap, replay(txs)), []);
  assert.equal(compareSnapshot({ ...snap, cash: 11 }, replay(txs)).length, 1);
});

test('summarize: gains against cost and money added', () => {
  const s = replay([tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 50), tx('2026-01-01 11:00:00', 'BUY', 'AAA', 1, 40, 40)]);
  const sum = summarize(s, { AAA: { price: 50, change: 2, name: 'Triple A' } });
  assert.equal(sum.cash, 10);
  assert.equal(sum.totals.value, 60);
  assert.equal(sum.totals.unrealizedGain, 10);
  assert.equal(sum.totals.allTimeGain, 10);
  assert.equal(sum.totals.dayChange, 2);
  assert.equal(sum.positions[0].name, 'Triple A');
});

test('valueHistory replays the history against daily closes', () => {
  const txs = [tx('2026-02-02 09:00:00', 'DEPOSIT', '', 0, 0, 100), tx('2026-02-03 09:00:00', 'BUY', 'AAA', 1, 50, 50)];
  const closes = { AAA: [{ day: '2026-02-02', close: 49 }, { day: '2026-02-03', close: 50 }, { day: '2026-02-04', close: 60 }] };
  const pts = valueHistory(txs, wallToMs('2026-02-01'), closes, { value: 115 }, '2026-02-05');
  assert.deepEqual(pts.map((p) => [p.day, p.value]), [['2026-02-02', 100], ['2026-02-03', 100], ['2026-02-04', 110], ['2026-02-05', 115]]);
});

test('DIVIDEND pays into cash, counts as a gain and remembers which payment it was', () => {
  const s = replay([
    tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 100),
    tx('2026-01-02 10:00:00', 'BUY', 'BND', 1, 74, 74),
    tx('2026-02-02 06:00:00', 'DIVIDEND', 'BND', 1, 0.24, 0.24, { incomeKey: 'BND:2026-02-02:DIV' }),
  ]);
  assert.equal(s.cash, 26.24);
  assert.equal(s.dividends, 0.24);
  assert.equal(s.netDeposits, 100);
  assert.equal(s.positions.get('BND').shares, 1);
  assert.equal(s.positions.get('BND').cost, 74);
  const back = fromSnapshot(toSnapshot(s));
  assert.ok(back.appliedIncome.has('BND:2026-02-02:DIV'));
  const sum = summarize(s, { BND: { price: 74, change: 0 } });
  assert.equal(sum.totals.allTimeGain, 0.24);
});

test('valueHistory has no fake drop at a split (Yahoo closes are split-adjusted)', () => {
  const txs = [
    tx('2026-04-01 09:00:00', 'DEPOSIT', '', 0, 0, 80),
    tx('2026-04-01 10:00:00', 'BUY', 'VGT', 0.1, 800, 80),
    tx('2026-04-21 06:00:00', 'SPLIT', 'VGT', 0.7, 0, 0, { ratio: 8 }),
  ];
  // Adjusted closes: $100 before and after the 8:1 split (i.e. $800 pre-split).
  const closes = { VGT: [{ day: '2026-04-20', close: 100 }, { day: '2026-04-21', close: 100 }] };
  const pts = valueHistory(txs, wallToMs('2026-04-15'), closes, null, '2026-04-22');
  assert.deepEqual(pts.filter((p) => p.day >= '2026-04-20').map((p) => p.value), [80, 80]);
});

test('parseLegacyTab reads holdings and estimates cost from the history column', () => {
  const rows = [
    ['Stock', 'Shares', 'Price per Share', 'Value', '', 'Transaction History'],
    [],
    ['VTI', 0.1, 359.4, 35.94, '', 'Dec 10, 2025'],
    ['Gold', 0, 334.4, 0, '', '+$30 GLD'],
    ['QQQ', 0.008, 650.99, 5.21, '', ''],
    ['', '', '', '', '', 'Dec 24, 2025'],
    ['', '', '', '', '', '-$30.89 Gold (at $411.93)'],
    ['', '', '', '', '', '+$10.89 VTI (at $634.78)'],
    ['', '', '', '', '', '+5 QQQ'],
    ['', '', 'Total', 41.15, '', '+$20.00 VTI'],
  ];
  const t = parseLegacyTab(rows, { GOLD: 'GLD' });
  assert.deepEqual(t.holdings, [
    { symbol: 'VTI', shares: 0.1, price: 359.4 },
    { symbol: 'Gold', shares: 0, price: 334.4 },
    { symbol: 'QQQ', shares: 0.008, price: 650.99 },
  ]);
  assert.equal(t.costs.VTI, 30.89);
  assert.equal(t.costs.QQQ, 5);
  assert.equal(t.costs.GLD, 0);
  assert.equal(t.firstDate, '2025-12-10');
  assert.equal(parseLegacyTab([['nothing']]), null);
});

test('spreadsheet copy never lets text become a formula', () => {
  const v = buildMirrorValues({
    updated: '2026-01-01 00:00:00',
    users: [{ email: 'a@b.c', name: 'A', role: 'child', account: 'X' }],
    accounts: [{ name: '=HACK()', txs: [{ ...tx('2026-01-01 10:00:00', 'DEPOSIT', '', 0, 0, 5), note: '+1' }], summary: summarize(replay([]), {}) }],
  });
  const row = v.Transactions[2];
  assert.equal(row[1], "'=HACK()");
  assert.equal(row[8], "'+1");
});
