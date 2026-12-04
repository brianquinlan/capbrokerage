// The trade confirmation email: laid out like a real brokerage's, but plainly
// from CAP Brokerage. Plain HTML tables with inline styles, because that's
// what email clients (Gmail, Outlook, Apple Mail) render reliably.

import { money, sharesStr } from './util.js';

const C = {
  brand: '#0b1b3a',
  green: '#21c07a',
  text: '#0f1729',
  muted: '#5b6478',
  faint: '#8a93a6',
  line: '#e6e9ef',
  soft: '#f5f7fa',
  up: '#0b8a4f',
  upSoft: '#e6f6ee',
  accent: '#1a56db',
};
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;

const SECURITY_TYPES = { EQUITY: 'Stock', ETF: 'ETF', MUTUALFUND: 'Mutual fund', INDEX: 'Index', CRYPTOCURRENCY: 'Cryptocurrency' };

export const LOGO_CID = 'cap-logo';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Cheap stocks need more than two decimals ($0.1234).
const priceStr = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 });

// tx.ts is "wall clock" ms: its UTC fields are the family's local time.
function when(tx, timezone) {
  const d = new Date(tx.ts);
  const fmt = (o) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(d);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value || '';
  return {
    long: fmt({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    short: fmt({ month: 'short', day: 'numeric', year: 'numeric' }),
    time: `${fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit' })} ${zone}`.trim(),
  };
}

// { tx, account, name, quote, cash, sharesHeld, appUrl, timezone } -> { subject, html, text }
// cash and sharesHeld are the account's balances after the trade.
export function tradeConfirmation({ tx, account, name, quote = {}, cash, sharesHeld, appUrl, timezone }) {
  const buy = tx.type === 'BUY';
  const verb = buy ? 'bought' : 'sold';
  const sym = tx.symbol;
  const security = quote.name && quote.name !== sym ? quote.name : '';
  const t = when(tx, timezone);
  const closed = quote.marketState && quote.marketState !== 'REGULAR';
  const first = String(name || account).split(' ')[0];

  const subject = `Trade confirmation: You ${verb} ${money(tx.amount)} of ${sym}`;
  const preheader = `Your order to ${buy ? 'buy' : 'sell'} ${sym} was filled: ${sharesStr(tx.shares)} shares at ${priceStr(tx.price)}.`;
  const holding = sharesHeld > 0 ? `${sharesStr(sharesHeld)} shares of ${sym}` : `No ${sym} (you sold it all)`;

  const rows = [
    ['Account', `${account} · CAP Brokerage`],
    ['Order number', tx.id],
    ['Action', buy ? 'Buy' : 'Sell'],
    ['Symbol', sym],
    ...(security ? [['Description', security]] : []),
    ...(SECURITY_TYPES[quote.quoteType] ? [['Security type', SECURITY_TYPES[quote.quoteType]]] : []),
    ['Order type', 'Market (dollar amount)'],
    ['Status', 'Filled'],
    ['Quantity', `${sharesStr(tx.shares)} shares`],
    ['Price per share', priceStr(tx.price)],
    ['Principal', money(tx.amount)],
    ['Commission', '$0.00'],
    ['Fees', '$0.00'],
    [buy ? 'Net amount (paid from cash)' : 'Net amount (added to cash)', money(tx.amount), true],
    ['Trade date', t.short],
    ['Settlement date', `${t.short} (same day)`],
    ['Time filled', t.time],
  ];
  const after = [
    ['Cash available to invest', money(cash)],
    [`${sym} you own now`, holding],
  ];
  const notes = [
    closed ? 'The market was closed when you placed this order, so it was filled at the most recent price.' : '',
    'Prices come from Yahoo Finance and may be delayed.',
  ].filter(Boolean);

  const detailRow = ([label, value, strong], i, all) => {
    const border = i < all.length - 1 ? `border-bottom:1px solid ${C.line};` : '';
    const weight = strong ? `font-weight:700;color:${C.text};` : '';
    return `<tr>
      <td style="padding:10px 0;${border}font-size:14px;color:${C.muted};${weight}">${esc(label)}</td>
      <td align="right" style="padding:10px 0;${border}font-size:14px;color:${C.text};${weight}">${esc(value)}</td>
    </tr>`;
  };

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.soft};font-family:${FONT};color:${C.text};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.soft};">
<tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">

    <!-- Header -->
    <tr><td style="background:${C.brand};border-radius:12px 12px 0 0;padding:18px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td width="36" style="vertical-align:middle;"><img src="cid:${LOGO_CID}" width="36" height="36" alt="" style="display:block;border:0;border-radius:8px;"></td>
        <td style="vertical-align:middle;padding-left:10px;white-space:nowrap;font-size:19px;font-weight:700;color:#ffffff;letter-spacing:-0.2px;">CAP Brokerage</td>
        <td align="right" style="vertical-align:middle;font-size:11px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;color:#a9b4cc;">Trade confirmation</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:${C.green};height:4px;line-height:4px;font-size:0;">&nbsp;</td></tr>

    <!-- Body -->
    <tr><td style="background:#ffffff;padding:28px 24px 8px;">
      <span style="display:inline-block;background:${C.upSoft};color:${C.up};font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;padding:4px 10px;border-radius:999px;">&#10003; Order filled</span>
      <h1 style="margin:14px 0 6px;font-size:24px;line-height:1.25;font-weight:700;color:${C.text};">You ${verb} ${esc(money(tx.amount))} of ${esc(sym)}</h1>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:${C.muted};">Hi ${esc(first)}, your order to ${buy ? 'buy' : 'sell'} ${security ? `${esc(security)} (${esc(sym)})` : esc(sym)} was filled on ${esc(t.long)} at ${esc(t.time)}. Here are the details for your records.</p>

      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:2px solid ${C.text};">
        ${rows.map(detailRow).join('')}
      </table>
    </td></tr>

    <!-- After the trade -->
    <tr><td style="background:#ffffff;padding:20px 24px 8px;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:${C.faint};margin-bottom:4px;">Your account after this trade</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${after.map(detailRow).join('')}
      </table>
    </td></tr>

    <tr><td style="background:#ffffff;padding:16px 24px 28px;border-radius:0 0 12px 12px;">
      ${appUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;"><tr><td style="background:${C.accent};border-radius:8px;">
        <a href="${esc(appUrl)}/#/activity" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">View your account</a>
      </td></tr></table>` : ''}
      ${notes.map((n) => `<p style="margin:0 0 6px;font-size:13px;line-height:1.5;color:${C.muted};">${esc(n)}</p>`).join('')}
      <p style="margin:0;font-size:13px;line-height:1.5;color:${C.muted};">Please check this confirmation. If anything looks wrong, tell a parent right away.</p>
    </td></tr>

    <!-- Fine print -->
    <tr><td style="padding:20px 24px 8px;font-size:11px;line-height:1.6;color:${C.faint};">
      <p style="margin:0 0 8px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;">Not FDIC insured &middot; Not SIPC protected &middot; May lose value &middot; Backed by the full faith and credit of your parents</p>
      <p style="margin:0 0 8px;">CAP Brokerage is a family brokerage. It is not a registered broker-dealer, a bank, or a member of FINRA or SIPC. There is no customer service phone line, but you can always ask at dinner. Past performance does not guarantee future allowance.</p>
      <p style="margin:0 0 8px;">You're getting this email because you placed a trade in your CAP Brokerage account. Please keep it for your records.</p>
      <p style="margin:0;">&copy; ${new Date(tx.ts).getUTCFullYear()} CAP Brokerage &middot; Member of the family</p>
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`;

  const pad = Math.max(...[...rows, ...after].map((r) => r[0].length)) + 2;
  const line = ([label, value]) => `  ${(label + ':').padEnd(pad)}${value}`;
  const text = [
    'CAP BROKERAGE - TRADE CONFIRMATION',
    '',
    `You ${verb} ${money(tx.amount)} of ${sym}`,
    '',
    `Hi ${first}, your order to ${buy ? 'buy' : 'sell'} ${security ? `${security} (${sym})` : sym} was filled on ${t.long} at ${t.time}. Here are the details for your records.`,
    '',
    ...rows.map(line),
    '',
    'YOUR ACCOUNT AFTER THIS TRADE',
    ...after.map(line),
    '',
    ...(appUrl ? [`View your account: ${appUrl}/#/activity`, ''] : []),
    ...notes,
    'Please check this confirmation. If anything looks wrong, tell a parent right away.',
    '',
    '--',
    'Not FDIC insured. Not SIPC protected. May lose value. Backed by the full faith and credit of your parents.',
    'CAP Brokerage is a family brokerage. It is not a registered broker-dealer, a bank, or a member of FINRA or SIPC.',
    'Past performance does not guarantee future allowance.',
  ].join('\n');

  return { subject, html, text };
}
