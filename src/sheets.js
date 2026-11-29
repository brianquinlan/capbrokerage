// The "CAP Brokerage" Google Sheet is now a read-only copy of what's in
// Firestore, rewritten by the app after every change:
//
//   People        who can sign in
//   Transactions  every transaction, oldest first
//   Holdings      current positions, cash and totals per account
//
// These tabs carry a "warning" protection so Sheets asks before anyone edits
// them; edits would be overwritten anyway. The original per-child tabs are
// never changed; the Setup page can import their holdings once.

import { sheets as sheetsApi, auth as gauth } from '@googleapis/sheets';
import { parseNumber, round2 } from './util.js';

export const MIRROR_TABS = { people: 'People', tx: 'Transactions', holdings: 'Holdings' };

// Values written with USER_ENTERED are interpreted like typing into a cell;
// make sure text can never become a formula.
const safeText = (s) => {
  const v = String(s ?? '');
  return /^[=+\-@]/.test(v) ? "'" + v : v;
};

// Reads one of the original per-child tabs:
//   A-D: Stock | Shares | Price per Share | Value   (current holdings)
//   F:   Transaction History, free text like "Dec 24, 2025", "+$5 QQQ",
//        "-$30.89 Gold (at $411.93)"
// Returns the holdings plus, per symbol, the dollars put in according to the
// history (buys minus sells), which is a good estimate of cost basis.
export function parseLegacyTab(rows, aliases = {}) {
  const headerIdx = rows.findIndex((r) => String(r?.[0] || '').trim().toLowerCase() === 'stock');
  if (headerIdx < 0) return null;
  const holdings = [];
  for (const r of rows.slice(headerIdx + 1)) {
    if (!r) continue;
    if (String(r[2] || '').trim().toLowerCase() === 'total') break;
    const symbol = String(r[0] || '').trim();
    const shares = parseNumber(r[1]);
    if (!symbol || !Number.isFinite(shares)) continue;
    const price = parseNumber(r[2]);
    holdings.push({ symbol, shares, price: Number.isFinite(price) ? price : null });
  }
  const canon = (sym) => aliases[sym.toUpperCase()] || sym.toUpperCase();
  const costs = {};
  let firstDate = null;
  for (const r of rows.slice(headerIdx + 1)) {
    const line = String(r?.[5] ?? '').trim();
    if (!line) continue;
    const m = line.match(/^([+-])\s*\$?\s*([\d,]*\.?\d+)\s+([A-Za-z^][A-Za-z0-9.^-]*)/);
    if (m) {
      const sym = canon(m[3]);
      const amt = Number(m[2].replace(/,/g, ''));
      costs[sym] = (costs[sym] || 0) + (m[1] === '+' ? amt : -amt);
    } else if (!firstDate) {
      const ms = Date.parse(line + ' 12:00 UTC');
      if (Number.isFinite(ms)) firstDate = new Date(ms).toISOString().slice(0, 10);
    }
  }
  for (const k of Object.keys(costs)) costs[k] = round2(Math.max(0, costs[k]));
  return { holdings, costs, firstDate };
}

const describeTx = (t) => {
  if (t.type === 'SPLIT') return t.note || `${t.ratio}-for-1 split`;
  if (t.type === 'ADJUST' && t.cost) return `${t.note || 'Correction'} (cost basis ${t.cost > 0 ? '+' : ''}${round2(t.cost)})`;
  return t.note || '';
};

// Builds the three tabs' contents. `data` = { updated, users, accounts: [{ name, txs, summary }] }
export function buildMirrorValues({ updated, users, accounts }) {
  const banner = `Read-only copy from CAP Brokerage, updated ${updated}. Changes made here are overwritten — use the app instead.`;
  const people = [[banner], ['Email', 'Name', 'Role', 'Account'], ...users.map((u) => [u.email, u.name, u.role, u.account || ''])];

  const all = accounts.flatMap((a) => a.txs.map((t) => ({ ...t, account: a.name })));
  all.sort((a, b) => a.ts - b.ts || a.account.localeCompare(b.account) || a.seq - b.seq);
  const tx = [
    [banner],
    ['Date', 'Account', 'Type', 'Symbol', 'Shares', 'Price', 'Amount', 'Entered By', 'Note', 'ID'],
    ...all.map((t) => [
      t.time,
      safeText(t.account),
      t.type,
      safeText(t.symbol || ''),
      t.shares ? t.shares : '',
      t.price ? t.price : '',
      t.amount ? t.amount : t.type === 'SPLIT' ? '' : 0,
      safeText(t.by || ''),
      safeText(describeTx(t)),
      t.id || '',
    ]),
  ];

  const holdings = [[banner], ['Account', 'Symbol', 'Name', 'Shares', 'Avg Cost', 'Price', 'Value', 'Gain/Loss', 'Gain %']];
  const pctStr = (x) => (x == null ? '' : `${(x * 100).toFixed(2)}%`);
  for (const a of accounts) {
    const s = a.summary;
    for (const p of s.positions) holdings.push([a.name, p.symbol, p.name, p.shares, round2(p.avgCost), p.price ?? '', p.value, p.gain, pctStr(p.gainPct)]);
    holdings.push([a.name, 'CASH', 'Cash', '', '', '', s.cash, '', '']);
    holdings.push([a.name, 'TOTAL', `Money added ${round2(s.totals.netDeposits)}`, '', '', '', s.totals.value, s.totals.allTimeGain, pctStr(s.totals.allTimeGainPct)]);
    holdings.push([]);
  }
  return { [MIRROR_TABS.people]: people, [MIRROR_TABS.tx]: tx, [MIRROR_TABS.holdings]: holdings };
}

export class SheetsMirror {
  constructor(spreadsheetId) {
    this.id = spreadsheetId;
    const auth = new gauth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    this.api = sheetsApi({ version: 'v4', auth });
    this.lastSync = null;
    this.lastError = null;
  }

  async meta() {
    const res = await this.api.spreadsheets.get({
      spreadsheetId: this.id,
      fields: 'properties.title,sheets.properties(sheetId,title)',
    });
    return { title: res.data.properties.title, sheets: res.data.sheets.map((s) => s.properties) };
  }

  async status() {
    try {
      const m = await this.meta();
      return { connected: true, title: m.title, url: `https://docs.google.com/spreadsheets/d/${this.id}/edit`, tabs: m.sheets.map((s) => s.title), lastSync: this.lastSync, lastError: this.lastError };
    } catch (err) {
      return { connected: false, url: `https://docs.google.com/spreadsheets/d/${this.id}/edit`, error: sheetError(err), lastSync: this.lastSync };
    }
  }

  async readLegacyTabs(aliases = {}) {
    const m = await this.meta();
    const titles = m.sheets.map((s) => s.title).filter((t) => !Object.values(MIRROR_TABS).includes(t) && t !== 'Users');
    const out = [];
    for (const title of titles) {
      const res = await this.api.spreadsheets.values.get({
        spreadsheetId: this.id,
        range: `'${title.replace(/'/g, "''")}'!A1:F300`,
        valueRenderOption: 'UNFORMATTED_VALUE',
      });
      const parsed = parseLegacyTab(res.data.values || [], aliases);
      if (parsed) out.push({ tab: title, account: title.trim(), ...parsed });
    }
    return out;
  }

  // Creates any missing mirror tabs (with a "warn before editing" protection).
  async ensureTabs() {
    const m = await this.meta();
    const have = new Set(m.sheets.map((s) => s.title));
    const missing = Object.values(MIRROR_TABS).filter((t) => !have.has(t));
    if (!missing.length) return m;
    await this.api.spreadsheets.batchUpdate({
      spreadsheetId: this.id,
      requestBody: { requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 2 } } } })) },
    });
    const after = await this.meta();
    const requests = [];
    for (const title of missing) {
      const sheetId = after.sheets.find((s) => s.title === title).sheetId;
      requests.push(
        { addProtectedRange: { protectedRange: { range: { sheetId }, description: 'Written by CAP Brokerage', warningOnly: true } } },
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 1, endRowIndex: 2 },
            cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.91, green: 0.94, blue: 0.98 } } },
            fields: 'userEnteredFormat(textFormat,backgroundColor)',
          },
        },
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { textFormat: { italic: true, foregroundColor: { red: 0.4, green: 0.4, blue: 0.45 } } } },
            fields: 'userEnteredFormat.textFormat',
          },
        }
      );
      if (title === MIRROR_TABS.tx) {
        requests.push({
          repeatCell: {
            range: { sheetId, startRowIndex: 2, startColumnIndex: 0, endColumnIndex: 1 },
            cell: { userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' } } },
            fields: 'userEnteredFormat.numberFormat',
          },
        });
      }
    }
    await this.api.spreadsheets.batchUpdate({ spreadsheetId: this.id, requestBody: { requests } });
    return after;
  }

  async write(data) {
    try {
      await this.ensureTabs();
      const values = buildMirrorValues(data);
      await this.api.spreadsheets.values.batchClear({
        spreadsheetId: this.id,
        requestBody: { ranges: Object.keys(values).map((t) => `${t}!A:Z`) },
      });
      await this.api.spreadsheets.values.batchUpdate({
        spreadsheetId: this.id,
        requestBody: {
          valueInputOption: 'USER_ENTERED',
          data: Object.entries(values).map(([t, v]) => ({ range: `${t}!A1`, values: v })),
        },
      });
      this.lastSync = new Date().toISOString();
      this.lastError = null;
    } catch (err) {
      this.lastError = sheetError(err);
      throw err;
    }
  }
}

function sheetError(err) {
  if (/permission|PERMISSION_DENIED|does not have/i.test(err.message || '')) return "The app can't open the spreadsheet. Share it (as Editor) with the app's service account.";
  if (/not found|Requested entity was not found/i.test(err.message || '')) return 'Spreadsheet not found. Check SPREADSHEET_ID.';
  return err.message || String(err);
}

// For local demos and tests: keeps the last copy in memory.
export class MemoryMirror {
  constructor({ legacy = [] } = {}) {
    this.legacy = legacy; // [{ tab, rows }]
    this.values = null;
    this.lastSync = null;
  }
  async status() {
    return { connected: true, demo: true, title: 'Demo spreadsheet (in memory)', tabs: [...this.legacy.map((l) => l.tab), ...(this.values ? Object.keys(this.values) : [])], lastSync: this.lastSync };
  }
  async readLegacyTabs(aliases = {}) {
    return this.legacy.map((t) => ({ tab: t.tab, account: t.tab.trim(), ...parseLegacyTab(t.rows, aliases) })).filter((t) => t.holdings);
  }
  async write(data) {
    this.values = buildMirrorValues(data);
    this.lastSync = new Date().toISOString();
  }
}
