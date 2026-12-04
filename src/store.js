// Storage. Firestore is the source of truth.
//
// Firestore layout:
//   users/{email}                          { email, name, role: 'admin'|'child', account }
//   accounts/{id}                          { name, seq, snapshot, createdAt, updatedAt }
//   accounts/{id}/transactions/{000001}    { seq, id, time, ts, day, type, symbol, shares,
//                                            price, amount, cost, ratio, splitKey, incomeKey, by, note }
//
// Every change goes through commit(): inside one Firestore transaction it reads
// the account, lets the caller decide what to record, appends the new
// transaction(s) and updates the account's snapshot. Two trades can never spend
// the same cash, even if several copies of the app are running.
//
// MemoryStore implements the same interface in memory for local demos and tests.

import { Firestore } from '@google-cloud/firestore';
import { applyTx, fromSnapshot, toSnapshot, replay, sortLedger } from './portfolio.js';
import { HttpError, dayOf, wallToMs } from './util.js';

export const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9 _.'-]{0,39}$/;
export const accountId = (name) => String(name).trim().toLowerCase();

export function validateAccountName(name) {
  const n = String(name || '').trim();
  if (!ACCOUNT_RE.test(n)) throw new HttpError(400, 'Account names can use letters, numbers, spaces and . _ \' - (up to 40 characters).');
  return n;
}

const TX_FIELDS = ['seq', 'id', 'time', 'ts', 'day', 'type', 'symbol', 'shares', 'price', 'amount', 'cost', 'ratio', 'splitKey', 'incomeKey', 'by', 'note'];
function cleanTx(tx) {
  const out = {};
  for (const k of TX_FIELDS) if (tx[k] !== undefined && tx[k] !== null && tx[k] !== '') out[k] = tx[k];
  return out;
}
function normalizeTx(d) {
  const ts = Number.isFinite(d.ts) ? d.ts : wallToMs(d.time);
  return { symbol: '', shares: 0, price: 0, amount: 0, note: '', by: '', ...d, ts, day: d.day || dayOf(ts) };
}

// Applies new transactions to a state; refuses anything that would leave the
// account inconsistent (negative cash, selling more than owned, ...).
function applyAll(state, txs) {
  for (const tx of txs) applyTx(state, tx);
  if (state.warnings.length) throw new HttpError(400, state.warnings[0]);
}

class Caches {
  constructor() {
    this.users = null;
    this.usersAt = 0;
    this.ledgers = new Map(); // id -> { seq, txs }
  }
}

export class FirestoreStore {
  constructor({ projectId, databaseId } = {}) {
    this.db = new Firestore({ ignoreUndefinedProperties: true, ...(projectId ? { projectId } : {}), ...(databaseId ? { databaseId } : {}) });
    this.c = new Caches();
  }
  accountRef(name) {
    return this.db.collection('accounts').doc(accountId(name));
  }

  // ---- people
  async listUsers({ fresh = false } = {}) {
    if (!fresh && this.c.users && Date.now() - this.c.usersAt < 30_000) return this.c.users;
    const snap = await this.db.collection('users').get();
    this.c.users = snap.docs.map((d) => d.data());
    this.c.usersAt = Date.now();
    return this.c.users;
  }
  async saveUser(user) {
    await this.db.collection('users').doc(user.email).set(user);
    this.c.users = null;
  }
  async deleteUser(email) {
    await this.db.collection('users').doc(email).delete();
    this.c.users = null;
  }

  // ---- accounts
  async listAccounts() {
    const snap = await this.db.collection('accounts').get();
    return snap.docs.map((d) => ({ name: d.get('name'), seq: d.get('seq') || 0, snapshot: d.get('snapshot') || {} }));
  }
  async getAccount(name) {
    const d = await this.accountRef(name).get();
    return d.exists ? { name: d.get('name'), seq: d.get('seq') || 0, snapshot: d.get('snapshot') || {} } : null;
  }
  async ensureAccount(name) {
    const n = validateAccountName(name);
    const ref = this.accountRef(n);
    await this.db.runTransaction(async (t) => {
      const d = await t.get(ref);
      if (!d.exists) t.set(ref, { name: n, seq: 0, snapshot: toSnapshot(fromSnapshot()), createdAt: Date.now(), updatedAt: Date.now() });
    });
    return n;
  }

  // The full history, cached until the account changes.
  async getLedger(name, account) {
    const acct = account || (await this.getAccount(name));
    if (!acct) return [];
    const id = accountId(name);
    const hit = this.c.ledgers.get(id);
    if (hit && hit.seq === acct.seq) return hit.txs;
    const snap = await this.accountRef(name).collection('transactions').orderBy('seq').get();
    const txs = sortLedger(snap.docs.map((d) => normalizeTx(d.data())));
    this.c.ledgers.set(id, { seq: acct.seq, txs });
    return txs;
  }

  // fn(state, { loadLedger }) -> array of new transactions. May run more than
  // once if Firestore retries, so it must only read and decide.
  async commit(name, fn, { create = false, rebuild = false } = {}) {
    const ref = this.accountRef(name);
    const result = await this.db.runTransaction(async (t) => {
      const d = await t.get(ref);
      if (!d.exists && !create) throw new HttpError(404, `There is no account named ${name}.`);
      const displayName = d.exists ? d.get('name') : validateAccountName(name);
      let seq = d.exists ? d.get('seq') || 0 : 0;
      const loadLedger = async () => {
        const q = await t.get(ref.collection('transactions').orderBy('seq'));
        return sortLedger(q.docs.map((x) => normalizeTx(x.data())));
      };
      let state;
      if (rebuild) {
        state = replay(await loadLedger());
        state.warnings = [];
      } else {
        state = fromSnapshot(d.exists ? d.get('snapshot') : undefined);
      }
      const txs = (await fn(state, { loadLedger })) || [];
      applyAll(state, txs);
      for (const tx of txs) {
        tx.seq = ++seq;
        t.create(ref.collection('transactions').doc(String(seq).padStart(6, '0')), cleanTx(tx));
      }
      t.set(ref, { name: displayName, seq, snapshot: toSnapshot(state), updatedAt: Date.now(), ...(d.exists ? {} : { createdAt: Date.now() }) }, { merge: true });
      return { txs, snapshot: toSnapshot(state), name: displayName };
    });
    return result;
  }
}

// ---------------------------------------------------------------------------
let memChain = Promise.resolve();
const memLock = (fn) => {
  const run = memChain.then(fn, fn);
  memChain = run.catch(() => {});
  return run;
};
const clone = (x) => structuredClone(x);

export class MemoryStore {
  constructor({ users = [], accounts = {} } = {}) {
    this.users = new Map(users.map((u) => [u.email, { ...u }]));
    this.accounts = new Map(); // id -> { name, seq, snapshot, txs }
    for (const [name, txs] of Object.entries(accounts)) {
      const state = replay(txs);
      const ledger = sortLedger(txs).map((t, i) => normalizeTx({ ...cleanTx(t), seq: i + 1 }));
      this.accounts.set(accountId(name), { name, seq: ledger.length, snapshot: toSnapshot(state), txs: ledger });
    }
  }
  async listUsers() {
    return [...this.users.values()].map(clone);
  }
  async saveUser(user) {
    this.users.set(user.email, { ...user });
  }
  async deleteUser(email) {
    this.users.delete(email);
  }
  async listAccounts() {
    return [...this.accounts.values()].map((a) => ({ name: a.name, seq: a.seq, snapshot: clone(a.snapshot) }));
  }
  async getAccount(name) {
    const a = this.accounts.get(accountId(name));
    return a ? { name: a.name, seq: a.seq, snapshot: clone(a.snapshot) } : null;
  }
  async ensureAccount(name) {
    const n = validateAccountName(name);
    if (!this.accounts.has(accountId(n))) this.accounts.set(accountId(n), { name: n, seq: 0, snapshot: toSnapshot(fromSnapshot()), txs: [] });
    return n;
  }
  async getLedger(name) {
    const a = this.accounts.get(accountId(name));
    return a ? a.txs.map(clone) : [];
  }
  async commit(name, fn, { create = false, rebuild = false } = {}) {
    return memLock(async () => {
      let a = this.accounts.get(accountId(name));
      if (!a && !create) throw new HttpError(404, `There is no account named ${name}.`);
      const displayName = a ? a.name : validateAccountName(name);
      const ledger = a ? a.txs.map(clone) : [];
      let state = rebuild ? replay(ledger) : fromSnapshot(a ? clone(a.snapshot) : undefined);
      state.warnings = [];
      const txs = (await fn(state, { loadLedger: async () => ledger.map(clone) })) || [];
      applyAll(state, txs);
      a ||= { name: displayName, seq: 0, txs: [] };
      for (const tx of txs) {
        tx.seq = ++a.seq;
        a.txs.push(normalizeTx(cleanTx(tx)));
      }
      a.txs = sortLedger(a.txs);
      a.snapshot = toSnapshot(state);
      this.accounts.set(accountId(displayName), a);
      return { txs, snapshot: clone(a.snapshot), name: displayName };
    });
  }
}
