// Everything that changes an account: trades, cash transfers, corrections,
// stock splits and dividends. Each runs inside store.commit(), which reads the account's
// current state, records the new transaction(s) and updates the balances in
// one atomic step.

import crypto from 'node:crypto';
import { config } from './config.js';
import { replay, newState, applyTx, sortLedger } from './portfolio.js';
import { HttpError, round2, round8, nowWallClock, wallToMs, dayOf, money, sharesStr, normalizeSymbol, DUST_SHARES } from './util.js';

export function newTx(fields) {
  const time = fields.time || nowWallClock(config.timezone);
  const ts = wallToMs(time);
  return {
    id: 'T' + time.replace(/\D/g, '').slice(2, 14) + '-' + crypto.randomBytes(3).toString('hex'),
    symbol: '',
    shares: 0,
    price: 0,
    amount: 0,
    note: '',
    ...fields,
    time,
    ts,
    day: dayOf(ts),
  };
}

function parseAmount(v, what = 'an amount') {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `Enter ${what} greater than $0.`);
  if (n > 1e9) throw new HttpError(400, 'That amount is too large.');
  return round2(n);
}

// side: 'buy' | 'sell'. Orders are in dollars; `all: true` sells the whole position.
export async function placeTrade({ store, market, user, account, side, symbol, amount, all }) {
  if (side !== 'buy' && side !== 'sell') throw new HttpError(400, 'Order side must be buy or sell.');
  const sym = normalizeSymbol(symbol);
  const q = await market.getQuote(sym, { fresh: true });
  const price = q.price;
  if (!(price > 0)) throw new HttpError(503, `No current price for ${sym}.`);
  if ((q.currency || 'USD') !== 'USD') throw new HttpError(400, `${sym} trades in ${q.currency}. Only US-dollar securities are supported.`);
  if (side === 'buy' && q.quoteType && !config.allowedTypes.includes(q.quoteType)) {
    throw new HttpError(400, `${sym} is a ${q.quoteType.toLowerCase()}, which can't be bought here.`);
  }
  const requested = all && side === 'sell' ? null : parseAmount(amount);
  if (requested != null && requested < config.minTrade) throw new HttpError(400, `The smallest order is ${money(config.minTrade)}.`);

  const { txs, snapshot } = await store.commit(account, (state) => {
    let shares, dollars;
    if (side === 'buy') {
      dollars = requested;
      if (dollars > round2(state.cash) + 1e-9) throw new HttpError(400, `Not enough cash. Buying power is ${money(state.cash)}.`);
      shares = round8(dollars / price);
      if (shares <= 0) throw new HttpError(400, 'That order is too small.');
    } else {
      const pos = state.positions.get(sym);
      if (!pos || pos.shares < DUST_SHARES) throw new HttpError(400, `You don't own any ${sym}.`);
      const positionValue = pos.shares * price;
      if (all) {
        shares = round8(pos.shares);
        dollars = round2(positionValue);
      } else {
        dollars = requested;
        if (dollars > round2(positionValue) + 0.005) throw new HttpError(400, `You only have ${money(positionValue)} of ${sym}.`);
        shares = round8(dollars / price);
        // Selling (almost) everything: sell exactly everything so no dust is left.
        if (pos.shares - shares < 1e-6 || (pos.shares - shares) * price < 0.01) {
          shares = round8(pos.shares);
          dollars = round2(positionValue);
        }
      }
    }
    return [
      newTx({
        type: side === 'buy' ? 'BUY' : 'SELL',
        symbol: sym,
        shares,
        price,
        amount: dollars,
        by: user.email,
        note: `${side === 'buy' ? 'Bought' : 'Sold'} ${sharesStr(shares)} ${sym} at ${money(price)}`,
      }),
    ];
  });
  return { tx: txs[0], quote: q, snapshot };
}

// Parent-only: move cash into or out of an account.
export async function transferCash({ store, user, account, direction, amount, note }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only a parent can move money in or out.');
  if (direction !== 'in' && direction !== 'out') throw new HttpError(400, 'Direction must be in or out.');
  const dollars = parseAmount(amount);
  const { txs } = await store.commit(account, (state) => {
    if (direction === 'out' && dollars > round2(state.cash) + 1e-9) throw new HttpError(400, `Only ${money(state.cash)} cash is available to withdraw.`);
    return [newTx({ type: direction === 'in' ? 'DEPOSIT' : 'WITHDRAWAL', amount: dollars, by: user.email, note: String(note || '').slice(0, 200) })];
  });
  return { tx: txs[0] };
}

// Parent-only: fix a mistake. kind 'cash': cash += cashChange.
// kind 'shares': symbol's shares += sharesChange and cost basis += costChange.
// Recorded as an ADJUST transaction with a required note, so it shows in the history.
export async function adjustAccount({ store, user, account, kind, symbol, cashChange, sharesChange, costChange, note }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only a parent can make corrections.');
  const why = String(note || '').trim().slice(0, 200);
  if (!why) throw new HttpError(400, 'Add a note saying what the correction is for.');
  const num = (v) => (v === '' || v == null ? 0 : Number(v));
  let fields;
  if (kind === 'cash') {
    const c = round2(num(cashChange));
    if (!Number.isFinite(c) || c === 0) throw new HttpError(400, 'Enter how much to add (+) or remove (−) from cash.');
    fields = { amount: c };
  } else if (kind === 'shares') {
    const sym = normalizeSymbol(symbol);
    const sh = round8(num(sharesChange));
    const cost = round2(num(costChange));
    if (!Number.isFinite(sh) || !Number.isFinite(cost) || (sh === 0 && cost === 0)) throw new HttpError(400, 'Enter a change in shares and/or cost basis.');
    fields = { symbol: sym, shares: sh, cost };
  } else {
    throw new HttpError(400, 'Choose what to correct: cash or shares.');
  }
  const { txs } = await store.commit(account, (state) => {
    if (fields.symbol && fields.shares < 0) {
      const have = state.positions.get(fields.symbol)?.shares || 0;
      if (have + fields.shares < -DUST_SHARES) throw new HttpError(400, `That would leave ${sharesStr(have + fields.shares)} shares of ${fields.symbol}.`);
    }
    if (fields.amount < 0 && state.cash + fields.amount < -0.005) throw new HttpError(400, `That would leave ${money(state.cash + fields.amount)} cash.`);
    return [newTx({ type: 'ADJUST', ...fields, by: user.email, note: why })];
  });
  return { tx: txs[0] };
}

// Records stock splits for shares the account held at the time, using Yahoo's
// split history. Each split is recorded once (tracked in the snapshot's
// appliedSplits). Returns the SPLIT transactions added.
const lastSplitCheck = new Map();
export async function recordSplits({ store, market }, account, snapshot, { force = false } = {}) {
  const key = account.toLowerCase();
  if (!force && Date.now() - (lastSplitCheck.get(key) || 0) < 10 * 60_000) return [];
  lastSplitCheck.set(key, Date.now());

  const today = dayOf(wallToMs(nowWallClock(config.timezone)));
  const applied = new Set(snapshot?.appliedSplits || []);
  const candidates = [];
  await Promise.all(
    (snapshot?.positions || []).map(async (p) => {
      if (!p.since) return;
      const splits = await market.splits(p.symbol, Date.parse(p.since) - 86400000);
      for (const s of splits) {
        const k = `${p.symbol}:${s.day}`;
        if (s.day > p.since && s.day <= today && !applied.has(k)) candidates.push({ symbol: p.symbol, ...s, key: k });
      }
    })
  );
  const added = [];
  for (const c of candidates.sort((a, b) => a.day.localeCompare(b.day))) {
    try {
      const { txs } = await store.commit(account, async (state, { loadLedger }) => {
        if (state.appliedSplits.has(c.key)) return [];
        const before = replay((await loadLedger()).filter((t) => t.day < c.day));
        const held = before.positions.get(c.symbol)?.shares || 0;
        if (held < DUST_SHARES) {
          state.appliedSplits.add(c.key); // held nothing then; nothing to record
          return [];
        }
        return [
          newTx({
            time: `${c.day} 06:00:00`,
            type: 'SPLIT',
            symbol: c.symbol,
            shares: round8(held * (c.ratio - 1)),
            ratio: c.ratio,
            splitKey: c.key,
            by: 'automatic',
            note: `${c.symbol} ${c.label} stock split: ${sharesStr(held)} shares became ${sharesStr(held * c.ratio)}`,
          }),
        ];
      });
      added.push(...txs);
    } catch (err) {
      console.error(`Recording split ${c.key} for ${account} failed:`, err.message);
    }
  }
  return added;
}

// Pays dividends, bond-fund interest and capital gains distributions into cash,
// using Yahoo's payment history. Shares count if they were held at the end of
// the day before the ex-dividend date, like at a real brokerage. Yahoo doesn't
// give the payment date, so the cash is recorded on the ex-dividend date. Each
// payment is recorded once (tracked in the snapshot's appliedIncome). Returns
// the DIVIDEND transactions added.
const lastIncomeCheck = new Map();
export async function recordIncome({ store, market }, account, { force = false } = {}) {
  const key = account.toLowerCase();
  if (!force && Date.now() - (lastIncomeCheck.get(key) || 0) < 10 * 60_000) return [];
  lastIncomeCheck.set(key, Date.now());

  const acct = await store.getAccount(account);
  if (!acct) return [];
  const today = dayOf(wallToMs(nowWallClock(config.timezone)));
  const applied = new Set(acct.snapshot?.appliedIncome || []);
  const ledger = sortLedger(await store.getLedger(acct.name, acct));

  // Every symbol the account has ever held, from the first day it was held.
  const firstHeld = {};
  for (const t of ledger) if (t.symbol && t.type !== 'DIVIDEND' && !(t.symbol in firstHeld)) firstHeld[t.symbol] = t.day;

  const found = [];
  await Promise.all(
    Object.entries(firstHeld).map(async ([symbol, first]) => {
      for (const e of await market.income(symbol, Date.parse(first) - 86400000)) {
        const k = `${symbol}:${e.day}:${e.kind}`;
        if (e.day > first && e.day <= today && !applied.has(k)) found.push({ symbol, ...e, key: k });
      }
    })
  );
  if (!found.length) return [];
  found.sort((a, b) => a.day.localeCompare(b.day) || a.key.localeCompare(b.key));

  // Shares held at the end of the day before each ex-date.
  const heldBefore = (txs, items) => {
    const s = newState();
    let i = 0;
    return items.map((c) => {
      while (i < txs.length && txs[i].day < c.day) applyTx(s, txs[i++]);
      return s.positions.get(c.symbol)?.shares || 0;
    });
  };
  const heldNow = heldBefore(ledger, found);
  const candidates = found.filter((c, i) => heldNow[i] >= DUST_SHARES);
  if (!candidates.length) return [];

  try {
    const { txs } = await store.commit(account, async (state, { loadLedger }) => {
      const todo = candidates.filter((c) => !state.appliedIncome.has(c.key));
      const held = heldBefore(sortLedger(await loadLedger()), todo);
      const out = [];
      todo.forEach((c, i) => {
        const amount = round2(held[i] * c.perShare);
        if (held[i] < DUST_SHARES || amount <= 0) {
          state.appliedIncome.add(c.key); // too small to pay anything
          return;
        }
        const what = c.kind === 'CG' ? 'Capital gains distribution' : 'Dividend';
        out.push(
          newTx({
            time: `${c.day} 06:00:00`,
            type: 'DIVIDEND',
            symbol: c.symbol,
            shares: round8(held[i]),
            price: c.perShare,
            amount,
            incomeKey: c.key,
            by: 'automatic',
            note: `${what} from ${c.symbol}: ${perShareStr(c.perShare)} per share on ${sharesStr(held[i])} shares`,
          })
        );
      });
      return out;
    });
    return txs;
  } catch (err) {
    console.error(`Recording dividends for ${account} failed:`, err.message);
    return [];
  }
}

// Per-share payments often have more than two decimals ($0.2431).
const perShareStr = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
