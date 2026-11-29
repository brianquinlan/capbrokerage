// Market data: current quotes, symbol search and price history.
//
// Uses Yahoo Finance through the yahoo-finance2 library (free, no API key,
// covers US stocks, ETFs, mutual funds and indexes). Yahoo does not offer an
// official API, so results are cached and failures are reported clearly.
//
// QUOTES=mock gives deterministic made-up prices for offline development.

import YahooFinance from 'yahoo-finance2';
import { HttpError, normalizeSymbol } from './util.js';

const TTL = { quote: 20_000, search: 3_600_000, chart: 600_000, chartIntraday: 120_000, splits: 12 * 3_600_000 };

class Cache {
  constructor() {
    this.map = new Map();
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (Date.now() > e.exp) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }
  set(key, value, ttl) {
    if (this.map.size > 2000) this.map.clear();
    this.map.set(key, { value, exp: Date.now() + ttl });
    return value;
  }
}

// Unvalidated Yahoo results carry times as epoch seconds.
function toIso(t) {
  if (t == null) return null;
  const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : new Date(t).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function toQuote(q) {
  return {
    symbol: q.symbol,
    name: q.longName || q.shortName || q.symbol,
    price: q.regularMarketPrice ?? null,
    change: q.regularMarketChange ?? 0,
    changePercent: q.regularMarketChangePercent != null ? q.regularMarketChangePercent / 100 : 0,
    previousClose: q.regularMarketPreviousClose ?? null,
    currency: q.currency || 'USD',
    quoteType: q.quoteType || null,
    exchange: q.fullExchangeName || q.exchange || null,
    marketState: q.marketState || null,
    marketTime: toIso(q.regularMarketTime),
    stats: {
      open: q.regularMarketOpen ?? null,
      dayHigh: q.regularMarketDayHigh ?? null,
      dayLow: q.regularMarketDayLow ?? null,
      fiftyTwoWeekHigh: q.fiftyTwoWeekHigh ?? null,
      fiftyTwoWeekLow: q.fiftyTwoWeekLow ?? null,
      marketCap: q.marketCap ?? null,
      peRatio: q.trailingPE ?? null,
      dividendYield: q.dividendYield != null ? q.dividendYield / 100 : q.trailingAnnualDividendYield ?? null,
      volume: q.regularMarketVolume ?? null,
    },
  };
}

class YahooProvider {
  constructor() {
    this.yf = new YahooFinance({ suppressNotices: ['yahooSurvey'], queue: { concurrency: 4 } });
  }
  async quotes(symbols) {
    const res = await this.yf.quote(symbols, { return: 'array' }, { validateResult: false });
    const out = {};
    for (const q of res || []) if (q && q.symbol) out[q.symbol.toUpperCase()] = toQuote(q);
    return out;
  }
  async search(query) {
    const res = await this.yf.search(query, { quotesCount: 10, newsCount: 0 }, { validateResult: false });
    return (res.quotes || [])
      .filter((q) => q.isYahooFinance !== false && q.symbol)
      .map((q) => ({
        symbol: q.symbol.toUpperCase(),
        name: q.longname || q.shortname || q.symbol,
        quoteType: q.quoteType,
        typeDisp: q.typeDisp,
        exchange: q.exchDisp || q.exchange,
      }));
  }
  async splits(symbol, period1) {
    const res = await this.yf.chart(symbol, { period1, interval: '1d', return: 'array' }, { validateResult: false });
    return (res.events?.splits || []).map((e) => ({
      t: typeof e.date === 'number' ? e.date * 1000 : new Date(e.date).getTime(),
      ratio: e.numerator / e.denominator,
      label: e.splitRatio || `${e.numerator}:${e.denominator}`,
    }));
  }
  async chart(symbol, { period1, interval }) {
    const res = await this.yf.chart(symbol, { period1, interval, return: 'array' }, { validateResult: false });
    return (res.quotes || [])
      .filter((p) => p.close != null)
      .map((p) => ({ t: typeof p.date === 'number' ? p.date * 1000 : new Date(p.date).getTime(), close: p.close }));
  }
}

// Deterministic fake market for development and tests.
export class MockProvider {
  static known = {
    VTI: ['Vanguard Total Stock Market ETF', 'ETF', 330],
    VOO: ['Vanguard S&P 500 ETF', 'ETF', 620],
    QQQ: ['Invesco QQQ Trust', 'ETF', 600],
    VGT: ['Vanguard Information Technology ETF', 'ETF', 720],
    SMH: ['VanEck Semiconductor ETF', 'ETF', 300],
    NVDA: ['NVIDIA Corporation', 'EQUITY', 180],
    GOOG: ['Alphabet Inc.', 'EQUITY', 300],
    WM: ['Waste Management, Inc.', 'EQUITY', 220],
    LMT: ['Lockheed Martin Corporation', 'EQUITY', 480],
    GLD: ['SPDR Gold Shares', 'ETF', 380],
    EFOI: ['Energy Focus, Inc.', 'EQUITY', 3],
    '^GSPC': ['S&P 500', 'INDEX', 6800],
    VFIAX: ['Vanguard 500 Index Fund Admiral Shares', 'MUTUALFUND', 600],
    BND: ['Vanguard Total Bond Market ETF', 'ETF', 74],
    AAPL: ['Apple Inc.', 'EQUITY', 270],
    TSLA: ['Tesla, Inc.', 'EQUITY', 400],
    'BTC-USD': ['Bitcoin USD', 'CRYPTOCURRENCY', 90000],
  };
  base(sym) {
    const k = MockProvider.known[sym];
    if (k) return k[2];
    let h = 0;
    for (const c of sym) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return 10 + (h % 400);
  }
  priceAt(sym, t) {
    const b = this.base(sym);
    const d = t / 86400000;
    let h = 0;
    for (const c of sym) h = (h * 17 + c.charCodeAt(0)) % 1000;
    return +(b * (1 + 0.12 * Math.sin(d / 40 + h) + 0.04 * Math.sin(d / 3 + h * 2) + 0.0003 * (d - 20400))).toFixed(2);
  }
  async quotes(symbols) {
    const out = {};
    const now = Date.now();
    for (const sym of symbols) {
      if (sym === 'FAKE') continue; // lets tests exercise "symbol not found"
      const k = MockProvider.known[sym];
      const price = this.priceAt(sym, now);
      const prev = this.priceAt(sym, now - 86400000);
      out[sym] = {
        symbol: sym,
        name: k ? k[0] : `${sym} Corp (mock)`,
        price,
        change: +(price - prev).toFixed(2),
        changePercent: (price - prev) / prev,
        previousClose: prev,
        currency: 'USD',
        quoteType: k ? k[1] : 'EQUITY',
        exchange: 'Mock Exchange',
        marketState: 'REGULAR',
        marketTime: new Date(now).toISOString(),
        stats: { open: prev, dayHigh: Math.max(price, prev), dayLow: Math.min(price, prev), fiftyTwoWeekHigh: price * 1.2, fiftyTwoWeekLow: price * 0.8, marketCap: null, peRatio: null, dividendYield: null, volume: 1234567 },
      };
    }
    return out;
  }
  async search(query) {
    const q = query.toUpperCase();
    return Object.entries(MockProvider.known)
      .filter(([s, [name]]) => s.includes(q) || name.toUpperCase().includes(q))
      .map(([s, [name, type]]) => ({ symbol: s, name, quoteType: type, typeDisp: type, exchange: 'Mock' }))
      .slice(0, 10);
  }
  // Tests can set provider.splitTable = { SYM: [{ t, ratio, label }] }.
  async splits(symbol) {
    return (this.splitTable?.[symbol] || []).map((x) => ({ ...x }));
  }
  async chart(symbol, { period1, interval }) {
    const step = { '5m': 300e3, '30m': 1800e3, '1h': 3600e3, '1d': 86400e3, '1wk': 7 * 86400e3 }[interval] || 86400e3;
    const out = [];
    const start = new Date(period1).getTime();
    for (let t = start; t <= Date.now(); t += step) {
      const wd = new Date(t).getUTCDay();
      if (step >= 86400e3 && (wd === 0 || wd === 6)) continue;
      out.push({ t, close: this.priceAt(symbol, t) });
    }
    return out;
  }
}

export class MarketData {
  constructor(kind = 'yahoo') {
    this.kind = kind;
    this.provider = kind === 'mock' ? new MockProvider() : new YahooProvider();
    this.cache = new Cache();
  }

  // Returns { SYM: quote } for the symbols that were found.
  async getQuotes(symbols, { fresh = false } = {}) {
    const unique = [...new Set(symbols.map((s) => s.toUpperCase()))];
    const out = {};
    const missing = [];
    for (const s of unique) {
      const hit = fresh ? undefined : this.cache.get('q:' + s);
      if (hit) out[s] = hit;
      else missing.push(s);
    }
    if (missing.length) {
      let fetched;
      try {
        fetched = await this.provider.quotes(missing);
      } catch (err) {
        console.error('Quote lookup failed:', err.message);
        throw new HttpError(503, 'Could not get prices from Yahoo Finance right now. Please try again in a minute.');
      }
      for (const [s, q] of Object.entries(fetched)) out[s] = this.cache.set('q:' + s, q, TTL.quote);
    }
    return out;
  }

  // Like getQuotes but never throws: used for portfolio display.
  async getQuotesSafe(symbols) {
    try {
      return await this.getQuotes(symbols);
    } catch {
      return {};
    }
  }

  async getQuote(symbol, opts) {
    const sym = normalizeSymbol(symbol);
    const q = (await this.getQuotes([sym], opts))[sym];
    if (!q || q.price == null) throw new HttpError(404, `Couldn't find a price for ${sym}.`);
    return q;
  }

  async search(query) {
    const q = String(query || '').trim().slice(0, 40);
    if (!q) return [];
    const key = 's:' + q.toLowerCase();
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      return this.cache.set(key, await this.provider.search(q), TTL.search);
    } catch (err) {
      console.error('Search failed:', err.message);
      throw new HttpError(503, 'Search is not available right now.');
    }
  }

  // Stock splits since a date: [{ day: 'YYYY-MM-DD', ratio, label }]. Never throws.
  async splits(symbol, sinceMs) {
    const since = new Date(sinceMs);
    since.setUTCDate(1);
    since.setUTCHours(0, 0, 0, 0);
    const key = `sp:${symbol}:${since.toISOString().slice(0, 10)}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    try {
      const raw = await this.provider.splits(symbol, since);
      const out = raw
        .filter((e) => Number.isFinite(e.ratio) && e.ratio > 0 && e.ratio !== 1)
        .map((e) => ({ day: new Date(e.t).toISOString().slice(0, 10), ratio: e.ratio, label: e.label }));
      return this.cache.set(key, out, TTL.splits);
    } catch (err) {
      console.error(`Split lookup failed for ${symbol}:`, err.message);
      return this.cache.set(key, [], 300_000);
    }
  }

  async chart(symbol, period1, interval) {
    const p1 = new Date(period1);
    p1.setUTCMinutes(0, 0, 0); // stable cache key
    const key = `c:${symbol}:${interval}:${p1.toISOString()}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const intraday = !['1d', '1wk', '1mo'].includes(interval);
    try {
      return this.cache.set(key, await this.provider.chart(symbol, { period1: p1, interval }), intraday ? TTL.chartIntraday : TTL.chart);
    } catch (err) {
      console.error(`Chart failed for ${symbol}:`, err.message);
      return [];
    }
  }
}

// Chart ranges for a single security's page.
export const SYMBOL_RANGES = {
  '1D': { days: 5, interval: '5m', lastSessionOnly: true },
  '1W': { days: 7, interval: '30m' },
  '1M': { days: 31, interval: '1d' },
  '3M': { days: 92, interval: '1d' },
  '1Y': { days: 366, interval: '1d' },
  '5Y': { days: 5 * 366, interval: '1wk' },
};
