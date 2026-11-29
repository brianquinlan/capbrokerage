// Demo data for local development (STORE=memory). Nothing here is saved.
import { MemoryStore } from './store.js';
import { MemoryMirror } from './sheets.js';
import { MockProvider } from './quotes.js';
import { dayOf, round2, round8, wallToMs } from './util.js';
import { config } from './config.js';

export function demoData() {
  const mock = new MockProvider();
  const admin = config.adminEmails[0] || 'parent@example.com';
  const users = [
    { email: admin, name: 'Dad', role: 'admin', account: '' },
    { email: 'connor@example.com', name: 'Connor', role: 'child', account: 'Connor' },
    { email: 'alex@example.com', name: 'Alex', role: 'child', account: 'Alex' },
    { email: 'pavel@example.com', name: 'Pavel', role: 'child', account: 'Pavel' },
  ];
  let n = 0;
  const tx = (time, type, symbol, amount) => {
    const ts = wallToMs(time);
    const price = symbol ? mock.priceAt(symbol, ts) : 0;
    return { id: `DEMO-${++n}`, time, ts, day: dayOf(ts), type, symbol: symbol || '', shares: symbol ? round8(amount / price) : 0, price, amount: round2(amount), by: admin, note: '' };
  };
  const accounts = {
    Connor: [
      tx('2025-12-10 10:00:00', 'DEPOSIT', '', 30),
      tx('2025-12-10 10:05:00', 'BUY', 'VTI', 30),
      tx('2025-12-24 09:00:00', 'DEPOSIT', '', 25),
      tx('2025-12-24 09:10:00', 'BUY', 'QQQ', 5),
      tx('2025-12-24 09:11:00', 'BUY', 'SMH', 5),
      tx('2025-12-24 09:12:00', 'BUY', 'NVDA', 10),
      tx('2026-03-06 15:00:00', 'BUY', 'LMT', 5),
      tx('2026-08-18 12:00:00', 'SELL', 'LMT', 4),
    ],
    Alex: [
      tx('2025-12-10 10:00:00', 'DEPOSIT', '', 100),
      tx('2025-12-10 10:01:00', 'BUY', 'VOO', 20),
      tx('2025-12-10 10:02:00', 'BUY', 'VTI', 30),
      tx('2025-12-30 10:00:00', 'BUY', 'QQQ', 20),
      tx('2026-03-28 10:00:00', 'DEPOSIT', '', 40),
      tx('2026-03-28 10:01:00', 'BUY', 'NVDA', 20),
      tx('2026-04-19 10:00:00', 'BUY', 'EFOI', 6.5),
    ],
    Pavel: [tx('2025-12-10 10:00:00', 'DEPOSIT', '', 40), tx('2025-12-10 10:01:00', 'BUY', 'GOOG', 30), tx('2025-12-31 10:00:00', 'BUY', 'WM', 5)],
  };
  return { users, accounts };
}

// What the original per-child tabs look like (used by the Setup page's import preview).
export function demoLegacyTabs() {
  const H = 'Transaction History';
  const f = (text) => ['', '', '', '', '', text];
  return [
    { tab: ' Connor', rows: [
      ['Stock', 'Shares', 'Price per Share', 'Value', '', H], [],
      ['VTI', 0.1, 359.4, 35.94, '', 'Dec 10, 2025'], ['QQQ', 0.008, 650.99, 5.21, '', '+$30 VTI'],
      ['SMH', 0.0137, 440.06, 6.03, '', ''], ['NVDA', 0.053, 150.49, 7.98, '', 'Dec 24, 2025'],
      f('+$5 QQQ'), f('+$5 VGT'), f('+$5 SMH'), f('+$10 NVDA'), [], f('March 6, 2026'), f('+10 LMT'), [],
      f('August 18, 2026'), f('-9.04 LMT'), f('-0.78 VGT'), ['', '', 'Total', 55.15, '', ''],
    ] },
    { tab: 'Alex', rows: [
      ['Stock', 'Shares', 'Price per Share', 'Value', '', H], [],
      ['Gold', 0, 334.4, 0, '', 'Dec 10, 2025'], ['VOO', 0.03306844805, 669.79, 22.15, '', '+$30 GLD'],
      ['VGT', 0.03031250417, 105.13, 3.19, '', ''], ['VTI', 0.1228689344, 359.4, 44.16, '', 'Dec 24, 2025'],
      ['QQQ', 0.068, 650.99, 44.27, '', '-$30.89 Gold (at $411.93)'], ['NVDA', 0.05332195798, 150.49, 8.02, '', '+$10.89 VOO (at $634.78)'],
      ['INX', 0.003140284353, 7297.49, 22.92, '', '+$10.00 VGT (at $766.32)'], ['EFOI', 1, 2.74, 2.74, '', '+$10.00 VTI (at $339.88)'],
      f('+$10.00 QQQ (at $623.93)'), [], f('Dec 30, 2025'), [], f('+$10.00 VOO (at $631.72)'), f('+$10.00 VGT (at $760.89)'),
      f('+$10.00 VTI (at $337.85)'), ['', '', 'Total', 147.44, '', '+$10.00 QQQ (at $619.43)'], f('+$10.00 NVDA (at $187.54)'), [],
      f('March 28, 2026'), [], f('+$20.00 QQQ (at $562.58)'), f('+$20.00 VTI (at $313.09)'), f('+$20.00 INX (at $6368.85)'), [],
      f('April 19, 2026'), [], f('+$6.50 EFOI (at $6.50)'),
    ] },
    { tab: 'Pavel', rows: [
      ['Stock', 'Shares', 'Price per Share', 'Value', '', H], [],
      ['GOOG', 0.1, 272.44, 27.24, '', 'Dec 10, 2025'], ['WM', 0.02275, 246.49, 5.61, '', '+$30 GOOG'],
      [], f('Dec 31, 2025'), f('+$5 WM'), ['', '', 'Total', 32.85, '', ''],
    ] },
  ];
}

export function demoStore() {
  return new MemoryStore(demoData());
}

export function demoMirror() {
  return new MemoryMirror({ legacy: demoLegacyTabs() });
}
