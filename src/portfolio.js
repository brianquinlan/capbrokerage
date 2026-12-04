// Turns an account's transaction history into balances, positions and gains.
//
// Every change to an account is a transaction in Firestore (the source of
// truth). Each account also keeps a running snapshot (cash, positions, ...)
// that is updated in the same atomic write; replaying the history must always
// produce the same snapshot.
//
// Transaction types:
//   DEPOSIT     cash added by a parent                         amount
//   WITHDRAWAL  cash taken out by a parent                     amount
//   BUY         cash -> shares                                 symbol, shares, price, amount
//   SELL        shares -> cash                                 symbol, shares, price, amount
//   OPENING     shares given without using cash (imported      symbol, shares, amount = cost basis
//               from the old spreadsheet). Counts as money added.
//   DIVIDEND    cash paid by a holding: a dividend, bond-fund   amount, symbol optional; when recorded
//               interest or a capital gains distribution.      automatically also shares (held),
//                                                              price (per share), incomeKey
//   SPLIT       stock split; shares added (negative for a       symbol, shares (signed), ratio
//               reverse split). Cost basis unchanged.
//   ADJUST      a parent's correction of a mistake:             amount = cash change (signed),
//               cash and/or shares and/or cost basis.          symbol, shares (signed), cost (signed)
//               Counts as money added/removed so it never looks like a gain or loss.
//
// Cost basis uses the average-cost method (like most brokerages use for funds).

import { round2, round8, dayOf, DUST_SHARES } from './util.js';

export const TX_TYPES = ['DEPOSIT', 'WITHDRAWAL', 'BUY', 'SELL', 'OPENING', 'DIVIDEND', 'SPLIT', 'ADJUST'];

export function sortLedger(txs) {
  return [...txs].sort((a, b) => a.ts - b.ts || (a.seq ?? 0) - (b.seq ?? 0));
}

export function newState() {
  return { cash: 0, positions: new Map(), realized: 0, netDeposits: 0, dividends: 0, appliedSplits: new Set(), appliedIncome: new Set(), warnings: [] };
}

const label = (tx) => `${tx.time || tx.day || ''} ${tx.type}${tx.symbol ? ' ' + tx.symbol : ''}`.trim();

export function applyTx(s, tx) {
  const amount = Math.abs(Number(tx.amount) || 0);
  const shares = Math.abs(Number(tx.shares) || 0);
  const pos = () => {
    if (!s.positions.has(tx.symbol)) s.positions.set(tx.symbol, { symbol: tx.symbol, shares: 0, cost: 0, since: tx.day });
    const p = s.positions.get(tx.symbol);
    if (p.shares < DUST_SHARES) p.since = tx.day; // re-opened position
    return p;
  };
  switch (tx.type) {
    case 'DEPOSIT':
      s.cash += amount;
      s.netDeposits += amount;
      break;
    case 'WITHDRAWAL':
      s.cash -= amount;
      s.netDeposits -= amount;
      break;
    case 'DIVIDEND':
      s.cash += amount;
      s.dividends += amount;
      if (tx.incomeKey) s.appliedIncome.add(tx.incomeKey);
      break;
    case 'OPENING': {
      const p = pos();
      p.shares += shares;
      p.cost += amount;
      s.netDeposits += amount;
      break;
    }
    case 'BUY': {
      const p = pos();
      p.shares += shares;
      p.cost += amount;
      s.cash -= amount;
      break;
    }
    case 'SELL': {
      const p = pos();
      let sold = shares;
      if (sold > p.shares + DUST_SHARES) {
        s.warnings.push(`${label(tx)}: sells ${sold} but only ${round8(p.shares)} were owned.`);
        sold = p.shares;
      }
      const avg = p.shares > 0 ? p.cost / p.shares : 0;
      const costRemoved = avg * sold;
      s.realized += amount - costRemoved;
      s.cash += amount;
      p.shares -= sold;
      p.cost -= costRemoved;
      break;
    }
    case 'SPLIT': {
      const p = pos();
      p.shares += Number(tx.shares) || 0; // signed
      if (tx.splitKey) s.appliedSplits.add(tx.splitKey);
      break;
    }
    case 'ADJUST': {
      const cash = Number(tx.amount) || 0; // signed
      const cost = Number(tx.cost) || 0; // signed
      s.cash += cash;
      s.netDeposits += cash + cost;
      if (tx.symbol) {
        const p = pos();
        p.shares += Number(tx.shares) || 0; // signed
        p.cost += cost;
        if (p.shares < -DUST_SHARES) s.warnings.push(`${label(tx)}: leaves a negative number of shares.`);
      }
      break;
    }
    default:
      s.warnings.push(`${label(tx)}: unknown type was ignored.`);
  }
  if (tx.symbol && s.positions.has(tx.symbol)) {
    const p = s.positions.get(tx.symbol);
    if (Math.abs(p.shares) < DUST_SHARES) s.positions.delete(tx.symbol);
  }
  if (s.cash < -0.005) s.warnings.push(`${label(tx)}: cash went negative (${round2(s.cash)}).`);
}

export function replay(txs) {
  const s = newState();
  for (const tx of sortLedger(txs)) applyTx(s, tx);
  return s;
}

// Snapshot <-> state (the snapshot is what's stored on the account document).
export function toSnapshot(s) {
  return {
    cash: round2(s.cash),
    realized: s.realized,
    netDeposits: round2(s.netDeposits),
    dividends: round2(s.dividends),
    positions: [...s.positions.values()].map((p) => ({ symbol: p.symbol, shares: round8(p.shares), cost: p.cost, since: p.since || null })),
    appliedSplits: [...s.appliedSplits].sort(),
    appliedIncome: [...s.appliedIncome].sort(),
  };
}

export function fromSnapshot(snap = {}) {
  const s = newState();
  s.cash = Number(snap.cash) || 0;
  s.realized = Number(snap.realized) || 0;
  s.netDeposits = Number(snap.netDeposits) || 0;
  s.dividends = Number(snap.dividends) || 0;
  for (const p of snap.positions || []) s.positions.set(p.symbol, { ...p });
  for (const k of snap.appliedSplits || []) s.appliedSplits.add(k);
  for (const k of snap.appliedIncome || []) s.appliedIncome.add(k);
  return s;
}

// Compares a stored snapshot with a replay of the history. Returns a list of differences.
export function compareSnapshot(snap, replayed) {
  const a = fromSnapshot(snap);
  const diffs = [];
  const near = (x, y, tol) => Math.abs(x - y) <= tol;
  if (!near(a.cash, replayed.cash, 0.006)) diffs.push(`cash ${round2(a.cash)} vs ${round2(replayed.cash)} from history`);
  const syms = new Set([...a.positions.keys(), ...replayed.positions.keys()]);
  for (const sym of syms) {
    const x = a.positions.get(sym)?.shares ?? 0;
    const y = replayed.positions.get(sym)?.shares ?? 0;
    if (!near(x, y, 1e-6)) diffs.push(`${sym} shares ${round8(x)} vs ${round8(y)} from history`);
  }
  return diffs;
}

// Combine a state with live quotes into what the Portfolio page shows.
export function summarize(state, quotes) {
  const positions = [];
  let invested = 0;
  let cost = 0;
  let dayChange = 0;
  for (const p of state.positions.values()) {
    const q = quotes[p.symbol] || {};
    const price = Number.isFinite(q.price) ? q.price : null;
    const value = price != null ? p.shares * price : p.cost; // fall back to cost if no price
    const posDay = price != null && Number.isFinite(q.change) ? p.shares * q.change : 0;
    invested += value;
    cost += p.cost;
    dayChange += posDay;
    positions.push({
      symbol: p.symbol,
      name: q.name || p.symbol,
      quoteType: q.quoteType || null,
      shares: round8(p.shares),
      price,
      priceMissing: price == null,
      changePercent: q.changePercent ?? null,
      value: round2(value),
      cost: round2(p.cost),
      avgCost: p.shares > 0 ? p.cost / p.shares : 0,
      gain: round2(value - p.cost),
      gainPct: p.cost > 0 ? (value - p.cost) / p.cost : null,
      dayChange: round2(posDay),
    });
  }
  positions.sort((a, b) => b.value - a.value);
  const total = invested + state.cash;
  const prevTotal = total - dayChange;
  return {
    cash: round2(state.cash),
    positions,
    totals: {
      value: round2(total),
      invested: round2(invested),
      cost: round2(cost),
      unrealizedGain: round2(invested - cost),
      realizedGain: round2(state.realized),
      dividends: round2(state.dividends),
      dayChange: round2(dayChange),
      dayChangePct: prevTotal > 0 ? dayChange / prevTotal : 0,
      netDeposits: round2(state.netDeposits),
      allTimeGain: round2(total - state.netDeposits),
      allTimeGainPct: state.netDeposits > 0 ? (total - state.netDeposits) / state.netDeposits : null,
    },
  };
}

export const RANGES = { '1W': 7, '1M': 31, '3M': 92, YTD: null, '1Y': 366, ALL: null };

export function rangeStart(range, txs, nowMs = Date.now()) {
  if (range === 'ALL') {
    const first = sortLedger(txs)[0];
    return first ? first.ts : nowMs - 31 * 86400000;
  }
  if (range === 'YTD') return Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1);
  return nowMs - (RANGES[range] ?? 31) * 86400000;
}

// Daily account value over a range, replaying the history against closing prices.
// `closesBySymbol` = { SYM: [{ day: 'YYYY-MM-DD', close }] } sorted by day.
// Yahoo's closes are split-adjusted (expressed in today's shares), so before a
// recorded SPLIT the close is scaled back up to the share count held then.
export function valueHistory(txs, startMs, closesBySymbol, live, todayDay) {
  const ledger = sortLedger(txs);
  const startDay = dayOf(startMs);

  const splits = {};
  for (const t of ledger) {
    if (t.type === 'SPLIT' && t.ratio > 0) (splits[t.symbol] ||= []).push({ day: t.day, ratio: t.ratio });
  }
  const splitFactor = (sym, day) => (splits[sym] || []).filter((x) => x.day > day).reduce((f, x) => f * x.ratio, 1);

  const days = new Set();
  for (const series of Object.values(closesBySymbol)) for (const c of series) if (c.day >= startDay) days.add(c.day);
  for (const t of ledger) if (t.day >= startDay) days.add(t.day);
  if (days.size === 0) days.add(startDay);
  const sortedDays = [...days].sort();

  const s = newState();
  let i = 0;
  const cursor = {};
  const lastClose = {};
  const points = [];
  for (const day of sortedDays) {
    while (i < ledger.length && ledger[i].day <= day) applyTx(s, ledger[i++]);
    let value = s.cash;
    for (const p of s.positions.values()) {
      const series = closesBySymbol[p.symbol] || [];
      let k = cursor[p.symbol] ?? 0;
      while (k < series.length && series[k].day <= day) {
        lastClose[p.symbol] = series[k].close;
        k++;
      }
      cursor[p.symbol] = k;
      const px = lastClose[p.symbol];
      value += px != null ? p.shares * px * splitFactor(p.symbol, day) : p.cost;
    }
    points.push({ day, value: round2(value), netDeposits: round2(s.netDeposits) });
  }
  if (live) {
    while (points.length && points[points.length - 1].day >= todayDay) points.pop();
    while (i < ledger.length) applyTx(s, ledger[i++]);
    points.push({ day: todayDay, value: round2(live.value), netDeposits: round2(s.netDeposits), live: true });
  }
  return points;
}
