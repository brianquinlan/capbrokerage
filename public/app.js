// CAP Brokerage front end. Plain JavaScript, no build step.

const app = document.getElementById('app');
const state = { config: null, me: null, account: null, renderToken: 0 };

// ---------------------------------------------------------------- helpers
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

function money(n, { sign = false } = {}) {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = Math.abs(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  if (n <= -0.005) return '−' + s;
  return (sign && n >= 0.005 ? '+' : '') + s;
}
const price = (n) => (n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 }));
function pct(n, { sign = true } = {}) {
  if (n == null || !Number.isFinite(n)) return '—';
  const v = n * 100;
  return (v < -0.0049 ? '−' : sign && v > 0.0049 ? '+' : '') + Math.abs(v).toFixed(2) + '%';
}
const shares = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 });
const tone = (n) => (n > 0.0049 ? 'up' : n < -0.0049 ? 'down' : 'muted');
const compact = (n) => (n == null ? '—' : Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n));

function wallDate(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0))) : new Date(s);
}
const fmtDay = (day, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => wallDate(day).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
const fmtClock = (time) => wallDate(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: { 'X-CAP': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Can't reach CAP Brokerage. Check your internet connection.", 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 && !path.startsWith('/auth/')) {
    state.me = null;
    renderLogin();
  }
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

const isAdmin = () => state.me?.role === 'admin';
const firstName = () => (state.me?.name || '').split(' ')[0];
const possessive = (name) => (name.endsWith('s') ? `${name}'` : `${name}'s`);
const acctPath = () => '/accounts/' + encodeURIComponent(state.account);

const ICON = {
  logo: '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#0b1b3a"/><path d="M12 44 L26 30 L34 38 L52 18" fill="none" stroke="#21c07a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="52" cy="18" r="5" fill="#21c07a"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><circle cx="17.5" cy="9" r="2.5"/><path d="M17 14.5c2.3.2 4 1.8 4.5 4.5"/></svg>',
  transfer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/></svg>',
};

// ---------------------------------------------------------------- login
let gsiLoaded;
function loadGsi() {
  gsiLoaded ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.appendChild(s);
  });
  return gsiLoaded;
}

async function renderLogin(message = '') {
  const cfg = state.config || {};
  app.innerHTML = `
    <div class="login"><div class="login-card">
      <div class="logo">${ICON.logo}<span>CAP Brokerage</span></div>
      <p>Your family's investing account</p>
      <div class="card">
        <div id="gsi-button"></div>
        <div class="error" id="login-error">${esc(message)}</div>
        <div class="note">Only family members on the list can sign in.</div>
        <div id="dev-login"></div>
      </div>
    </div></div>`;
  if (cfg.googleClientId) {
    try {
      await loadGsi();
      google.accounts.id.initialize({
        client_id: cfg.googleClientId,
        callback: async (r) => {
          try {
            await api('/auth/google', { method: 'POST', body: { credential: r.credential } });
            boot();
          } catch (e) {
            renderLogin(e.message);
          }
        },
      });
      google.accounts.id.renderButton($('#gsi-button'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', width: 280 });
    } catch (e) {
      $('#login-error').textContent = e.message;
    }
  } else if (!cfg.devLogin) {
    $('#login-error').textContent = 'Sign-in is not configured yet (GOOGLE_CLIENT_ID is missing).';
  }
  if (cfg.devLogin) {
    try {
      const users = await api('/auth/dev-users');
      const box = $('#dev-login');
      box.className = 'dev-users';
      box.innerHTML = `<div class="note"><b>Developer sign-in</b> (local only)</div>` +
        users.map((u) => `<button class="btn ghost small" data-email="${esc(u.email)}">${esc(u.name)} · ${esc(u.email)}</button>`).join('');
      box.addEventListener('click', async (e) => {
        const b = e.target.closest('button[data-email]');
        if (!b) return;
        await api('/auth/dev', { method: 'POST', body: { email: b.dataset.email } });
        boot();
      });
    } catch { /* ignore */ }
  }
}

async function logout() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  try { google.accounts.id.disableAutoSelect(); } catch { /* not loaded */ }
  state.me = null;
  renderLogin();
}

// ---------------------------------------------------------------- shell
function renderShell() {
  const admin = isAdmin();
  const links = [
    ['portfolio', '#/', 'Portfolio', ICON.home],
    ['activity', '#/activity', 'Activity', ICON.list],
    ...(admin ? [['family', '#/family', 'Family', ICON.people], ['transfers', '#/transfers', 'Transfers', ICON.transfer], ['setup', '#/setup', 'Setup', ICON.gear]] : []),
  ];
  const accounts = state.me.accounts;
  const initials = (state.me.name || state.me.email).trim()[0].toUpperCase();
  const cfg = state.config;
  app.innerHTML = `
    <header class="topbar"><div class="topbar-inner">
      <a class="logo" href="#/" aria-label="CAP Brokerage home">${ICON.logo}<span class="full">CAP Brokerage</span></a>
      <div class="search" role="search">
        ${ICON.search}
        <input id="search" type="search" placeholder="Search stocks, ETFs, funds" autocomplete="off" aria-label="Search for a stock or fund" />
        <div class="search-results" id="search-results" role="listbox"></div>
      </div>
      <nav class="nav">${links.map(([k, href, label]) => `<a href="${href}" data-nav="${k}">${label}</a>`).join('')}</nav>
      <div class="who">
        ${accounts.length > 1 ? `<select class="acct-select" id="acct" aria-label="Account">${accounts.map((a) => `<option ${a === state.account ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>` : ''}
        <div class="menu">
          <button class="avatar" id="avatar" aria-label="Account menu">${esc(initials)}</button>
          <div class="menu-pop" id="menu-pop">
            <div class="me"><b>${esc(state.me.name)}</b><span>${esc(state.me.email)}</span><br/><span>${admin ? 'Parent' : 'Account: ' + esc(state.account || '—')}</span></div>
            <button id="signout">Sign out</button>
          </div>
        </div>
      </div>
    </div></header>
    ${cfg.demo || cfg.mockQuotes ? `<div class="banner">Demo mode: ${cfg.demo ? 'sample data, nothing is saved' : ''}${cfg.demo && cfg.mockQuotes ? ' · ' : ''}${cfg.mockQuotes ? 'prices are made up' : ''}</div>` : ''}
    <main id="view"></main>
    <nav class="tabbar">${links.slice(0, 5).map(([k, href, label, icon]) => `<a href="${href}" data-nav="${k}">${icon}<span>${label}</span></a>`).join('')}</nav>`;

  $('#acct')?.addEventListener('change', (e) => {
    state.account = e.target.value;
    store.set('cap.account', state.account);
    route();
  });
  const pop = $('#menu-pop');
  $('#avatar').addEventListener('click', (e) => { e.stopPropagation(); pop.classList.toggle('open'); });
  document.addEventListener('click', () => pop.classList.remove('open'));
  $('#signout').addEventListener('click', logout);
  setupSearch();
}

function setAccount(name) {
  state.account = name;
  store.set('cap.account', name);
  const sel = $('#acct');
  if (sel) sel.value = name;
}

// ---------------------------------------------------------------- search
function setupSearch() {
  const input = $('#search');
  const box = $('#search-results');
  let timer;
  let results = [];
  let active = -1;
  let seq = 0;
  const close = () => { box.classList.remove('open'); active = -1; };
  const go = (sym) => { input.value = ''; close(); input.blur(); location.hash = '#/stock/' + encodeURIComponent(sym); };
  const draw = () => {
    if (!input.value.trim()) return close();
    box.innerHTML = results.length
      ? results.map((r, i) => `<button class="search-item ${i === active ? 'active' : ''}" data-sym="${esc(r.symbol)}" role="option"><span class="sym">${esc(r.symbol)}</span><span class="nm">${esc(r.name)}</span><span class="tp">${esc(r.typeDisp || r.quoteType || '')}</span></button>`).join('')
      : `<div class="search-empty">No matches. Press Enter to look up “${esc(input.value.trim().toUpperCase())}”.</div>`;
    box.classList.add('open');
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) return close();
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const r = await api('/search?q=' + encodeURIComponent(q));
        if (my !== seq) return;
        results = r;
        active = -1;
        draw();
      } catch (e) {
        box.innerHTML = `<div class="search-empty">${esc(e.message)}</div>`;
        box.classList.add('open');
      }
    }, 220);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(active + 1, results.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); input.blur(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = results[active] || results.find((r) => r.symbol === input.value.trim().toUpperCase());
      const sym = pick ? pick.symbol : input.value.trim().toUpperCase();
      if (sym) go(sym);
    }
  });
  box.addEventListener('mousedown', (e) => {
    const b = e.target.closest('[data-sym]');
    if (b) { e.preventDefault(); go(b.dataset.sym); }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

// ---------------------------------------------------------------- chart
// Single-series line chart with a crosshair. Points: [{ y, label }].
function drawChart(el, pts, opts = {}) {
  el._chart = { pts, opts };
  if (!el._ro) {
    el._ro = new ResizeObserver(() => el._chart && paint(el));
    el._ro.observe(el);
  }
  paint(el);
}

function paint(el) {
  const { pts, opts } = el._chart;
  const W = el.clientWidth || 600;
  const H = el.clientHeight || 260;
  if (!pts.length) {
    el.innerHTML = `<div class="empty">${esc(opts.emptyText || 'No data for this period yet')}</div>`;
    return;
  }
  const color = opts.up === false ? 'var(--chart-down)' : 'var(--chart-up)';
  const ys = pts.map((p) => p.y);
  if (opts.baseline != null) ys.push(opts.baseline);
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (max - min < 1e-9) { min -= Math.max(1, Math.abs(min) * 0.01); max += Math.max(1, Math.abs(max) * 0.01); }
  const span = max - min;
  min -= span * 0.08;
  max += span * 0.08;
  const slots = Math.max(opts.slots || 0, pts.length);
  const top = 22, bottom = 6;
  const x = (i) => (slots <= 1 ? W / 2 : (i * W) / (slots - 1));
  const y = (v) => top + (1 - (v - min) / (max - min)) * (H - top - bottom);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
  const base = opts.baseline != null ? `<line x1="0" x2="${W}" y1="${y(opts.baseline)}" y2="${y(opts.baseline)}" style="stroke:var(--faint)" stroke-width="1" stroke-dasharray="2 4" />` : '';
  const last = pts.length - 1;
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(opts.ariaLabel || 'Price chart')}">
      ${base}
      <path d="${d}" fill="none" style="stroke:${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
      ${pts.length === 1 || opts.slots ? `<circle cx="${x(last)}" cy="${y(pts[last].y)}" r="4" style="fill:${color}" />` : ''}
      <g class="hover" style="display:none">
        <line class="vl" y1="${top - 4}" y2="${H}" style="stroke:var(--faint)" stroke-width="1" />
        <circle class="dot" r="5" style="fill:${color};stroke:var(--bg)" stroke-width="2" />
      </g>
    </svg>
    <div class="tip" style="display:none"></div>`;
  const g = $('.hover', el), vl = $('.vl', el), dot = $('.dot', el), tip = $('.tip', el);
  const show = (clientX) => {
    const r = el.getBoundingClientRect();
    const px = Math.min(Math.max(clientX - r.left, 0), r.width);
    const i = Math.min(last, Math.max(0, Math.round((px / r.width) * (slots - 1))));
    const cx = x(i);
    g.style.display = '';
    vl.setAttribute('x1', cx); vl.setAttribute('x2', cx);
    dot.setAttribute('cx', cx); dot.setAttribute('cy', y(pts[i].y));
    tip.style.display = '';
    tip.textContent = pts[i].label;
    tip.style.left = Math.min(Math.max((cx / W) * r.width, 50), r.width - 50) + 'px';
    opts.onHover?.(pts[i], i);
  };
  const hide = () => { g.style.display = 'none'; tip.style.display = 'none'; opts.onHover?.(null); };
  el.onpointermove = (e) => show(e.clientX);
  el.onpointerdown = (e) => show(e.clientX);
  el.onpointerleave = hide;
  el.onpointercancel = hide;
}

// Account-value chart in the style of a brokerage statement: filled area
// from $0, dollar gridlines, date axis, and a hover box with date and value.
// Points: [{ y, day: 'YYYY-MM-DD', live }]
function niceStep(span, count) {
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function axisMoney(v, step) {
  if (v === 0) return '$0';
  if (step >= 1e6) return `$${+(v / 1e6).toFixed(2)}M`;
  if (step >= 1e3) return `$${+(v / 1e3).toFixed(1)}K`;
  if (step >= 1) return `$${Math.round(v).toLocaleString('en-US')}`;
  return `$${v.toFixed(2)}`;
}
function dateTicks(days) {
  const n = days.length;
  if (n < 2) return [];
  const span = (Date.parse(days[n - 1]) - Date.parse(days[0])) / 86400000;
  let ticks = [];
  if (span > 500) {
    for (let i = 1; i < n; i++) if (days[i].slice(0, 4) !== days[i - 1].slice(0, 4)) ticks.push([i, days[i].slice(0, 4)]);
  } else if (span > 60) {
    for (let i = 1; i < n; i++) {
      if (days[i].slice(0, 7) === days[i - 1].slice(0, 7)) continue;
      const d = wallDate(days[i]);
      const m = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
      ticks.push([i, d.getUTCMonth() === 0 ? `${m} ${d.getUTCFullYear()}` : m]);
    }
  } else {
    const k = Math.max(1, Math.round((n - 1) / 5));
    for (let i = 0; i < n; i += k) ticks.push([i, fmtDay(days[i], { month: 'short', day: 'numeric' })]);
  }
  const every = Math.ceil(ticks.length / 7);
  return ticks.filter((_, j) => j % every === 0);
}

function drawAreaChart(el, pts, opts = {}) {
  el._area = { pts, opts };
  if (!el._ro) {
    el._ro = new ResizeObserver(() => el._area && paintArea(el));
    el._ro.observe(el);
  }
  paintArea(el);
}

function paintArea(el) {
  const { pts, opts } = el._area;
  const W = el.clientWidth || 600;
  const H = el.clientHeight || 300;
  if (!pts.length) {
    el.innerHTML = `<div class="empty">${esc(opts.emptyText || 'No data for this period yet')}</div>`;
    return;
  }
  const maxV = Math.max(...pts.map((p) => p.y), 0);
  const minV = Math.min(...pts.map((p) => p.y), 0);
  const step = niceStep(Math.max(maxV - minV, 1), 4);
  const top = Math.ceil(maxV / step) * step || step;
  const bottom = Math.floor(minV / step) * step;
  const yTicks = [];
  for (let v = bottom; v <= top + step / 2; v += step) yTicks.push(v);
  const labelW = Math.max(...yTicks.map((v) => axisMoney(v, step).length)) * 7.5 + 12;
  const padL = labelW, padR = 6, padT = 8, padB = 26;
  const n = pts.length;
  const x = (i) => padL + (n === 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (n - 1));
  const y = (v) => padT + (1 - (v - bottom) / (top - bottom)) * (H - padT - padB);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join('');
  const area = `${line}L${x(n - 1).toFixed(1)},${y(Math.max(bottom, 0))}L${x(0).toFixed(1)},${y(Math.max(bottom, 0))}Z`;
  const xt = dateTicks(pts.map((p) => p.day));
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.ariaLabel || 'Account value')}">
      ${yTicks.map((v) => `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" class="grid ${v === 0 ? 'zero' : ''}" /><text x="${padL - 10}" y="${y(v) + 4}" text-anchor="end" class="ylab">${axisMoney(v, step)}</text>`).join('')}
      ${xt.map(([i, lab]) => `<line x1="${x(i)}" x2="${x(i)}" y1="${H - padB}" y2="${H - padB + 5}" class="tick" /><text x="${x(i)}" y="${H - 6}" text-anchor="middle" class="xlab">${esc(lab)}</text>`).join('')}
      <path d="${area}" class="area-fill" />
      <path d="${line}" class="area-line" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      ${n === 1 ? `<circle cx="${x(0)}" cy="${y(pts[0].y)}" r="4" class="area-dot" />` : ''}
      <g class="hover" style="display:none">
        <line class="vl" y1="${padT}" y2="${H - padB}" />
        <circle class="dot area-dot" r="5" />
      </g>
    </svg>
    <div class="area-tip" style="display:none"></div>`;
  const g = $('.hover', el), vl = $('.vl', el), dot = $('.dot', el), tip = $('.area-tip', el);
  const show = (clientX) => {
    const r = el.getBoundingClientRect();
    const px = Math.min(Math.max(clientX - r.left, padL), W - padR);
    const i = n === 1 ? 0 : Math.round(((px - padL) / (W - padL - padR)) * (n - 1));
    const cx = x(i), cy = y(pts[i].y);
    g.style.display = '';
    vl.setAttribute('x1', cx); vl.setAttribute('x2', cx);
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    tip.style.display = '';
    tip.innerHTML = `<div class="d">${pts[i].live ? 'Now' : fmtDay(pts[i].day)}</div><div class="v">${money(pts[i].y)}</div>`;
    const tw = tip.offsetWidth;
    const left = cx + 12 + tw > W ? cx - 12 - tw : cx + 12;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = Math.max(0, Math.min(cy - 52, H - padB - 52)) + 'px';
  };
  const hide = () => { g.style.display = 'none'; tip.style.display = 'none'; };
  el.onpointermove = (e) => show(e.clientX);
  el.onpointerdown = (e) => show(e.clientX);
  el.onpointerleave = hide;
  el.onpointercancel = hide;
}

function rangeButtons(el, ranges, current, up, onPick) {
  el.style.setProperty('--range-color', up == null ? 'var(--chart-line)' : up === false ? 'var(--chart-down)' : 'var(--chart-up)');
  el.innerHTML = ranges.map((r) => `<button data-r="${r}" class="${r === current ? 'active' : ''}" aria-pressed="${r === current}">${r}</button>`).join('');
  el.onclick = (e) => { const b = e.target.closest('button[data-r]'); if (b) onPick(b.dataset.r); };
}

const RANGE_LABEL = { '1D': 'Today', '1W': 'Past week', '1M': 'Past month', '3M': 'Past 3 months', YTD: 'Year to date', '1Y': 'Past year', ALL: 'All time', '5Y': 'Past 5 years' };

// ---------------------------------------------------------------- portfolio
const POPULAR = [
  ['VOO', 'S&P 500 index fund (ETF)'],
  ['VTI', 'Whole US stock market (ETF)'],
  ['QQQ', 'Nasdaq-100 tech-heavy (ETF)'],
  ['BND', 'US bonds (ETF)'],
  ['VFIAX', 'S&P 500 mutual fund'],
  ['AAPL', 'Apple'],
];

async function viewPortfolio(view, token) {
  const range = store.get('cap.range') || '1M';
  const p = await api(acctPath() + '/portfolio');
  if (token !== state.renderToken) return;
  const t = p.totals;
  const mine = !isAdmin();
  view.innerHTML = `
    <div class="grid">
      <div>
        <div class="eyebrow">${mine ? `Hi ${esc(firstName())} — your portfolio` : `${esc(possessive(state.account))} portfolio`}</div>
        <div class="hero-value" id="hv">${money(t.value)}</div>
        <div class="hero-change"><span class="${tone(t.dayChange)}">${money(t.dayChange, { sign: true })} (${pct(t.dayChangePct)})</span> <span class="lbl">Today</span></div>
        <div class="ranges area-ranges" id="ranges"></div>
        <div class="range-stats" id="rstats"></div>
        <div class="chart area-chart" id="chart"></div>

        <div class="section-title" style="margin-top:28px">Summary</div>
        <div class="stats">
          <div class="stat"><div class="k">Today</div><div class="v ${tone(t.dayChange)}">${money(t.dayChange, { sign: true })}</div><div class="s ${tone(t.dayChange)}">${pct(t.dayChangePct)}</div></div>
          <div class="stat"><div class="k">Total gain (all time)</div><div class="v ${tone(t.allTimeGain)}">${money(t.allTimeGain, { sign: true })}</div><div class="s ${tone(t.allTimeGain)}">${t.allTimeGainPct == null ? '' : pct(t.allTimeGainPct)}</div></div>
          <div class="stat"><div class="k">Invested</div><div class="v">${money(t.invested)}</div><div class="s muted">${p.positions.length} holding${p.positions.length === 1 ? '' : 's'}</div></div>
          <div class="stat"><div class="k">Money added</div><div class="v">${money(t.netDeposits)}</div><div class="s muted">deposits − withdrawals</div></div>
        </div>
        ${p.warnings?.length ? `<div class="card" style="margin-top:16px"><h3>Spreadsheet warnings</h3><ul class="warn-list">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}

        <div class="section-title">Holdings <small>Tap a row to trade</small></div>
        ${p.positions.length ? `<div class="table-wrap">${holdingsTable(p)}</div>` : `<div class="empty-state"><b>No investments yet</b>Search for a stock or fund above, or pick one from the list to make your first trade.</div>`}
      </div>
      <aside class="side">
        <div class="card">
          <div class="eyebrow">Buying power</div>
          <div class="hero-value" style="font-size:30px">${money(p.cash)}</div>
          <div class="note" style="margin:4px 0 14px">Cash ready to invest. It doesn't earn interest.</div>
          ${isAdmin() ? `<a class="btn block ghost" href="#/transfers">Add or withdraw money</a>` : `<div class="note">Need more? Ask a parent to add money.</div>`}
        </div>
        <div class="card">
          <h3>Popular picks</h3>
          <div class="rows">${POPULAR.map(([s, d]) => `<a class="row" href="#/stock/${s}"><span class="k"><b style="color:var(--text)">${s}</b> &nbsp;${d}</span><span class="v">›</span></a>`).join('')}</div>
          <div class="note">Not advice — just common starting points.</div>
        </div>
      </aside>
    </div>`;

  $$('tbody tr[data-sym]', view).forEach((tr) => tr.addEventListener('click', () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.sym))));

  const chartEl = $('#chart', view);
  let rangeSeq = 0;
  const loadRange = async (r) => {
    const mySeq = ++rangeSeq;
    store.set('cap.range', r);
    rangeButtons($('#ranges', view), ['1W', '1M', '3M', 'YTD', '1Y', 'ALL'], r, null, loadRange);
    let h;
    try {
      h = await api(`${acctPath()}/history?range=${r}`);
    } catch (e) {
      if (mySeq === rangeSeq) chartEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      return;
    }
    if (token !== state.renderToken || mySeq !== rangeSeq) return; // a newer range was picked
    const pts = h.points;
    const first = pts[0], last = pts[pts.length - 1];
    // Like a brokerage statement: ending = beginning + deposits/withdrawals + returns.
    // "All" starts from $0, so every deposit counts and returns = value − money added.
    const begin = r === 'ALL' || !first ? 0 : first.value;
    const flows = !last ? 0 : r === 'ALL' ? last.netDeposits : last.netDeposits - first.netDeposits;
    const end = last ? last.value : t.value;
    const returns = end - begin - flows;
    const basis = begin + Math.max(0, flows);
    const rate = basis > 0 ? returns / basis : 0;
    const asOf = last ? `as of ${fmtDay(last.day, { month: 'numeric', day: 'numeric', year: 'numeric' })}` : '';
    const arrow = (n) => (Math.abs(n) < 0.005 ? '' : `<span class="arrow ${n > 0 ? 'up' : 'down'}" aria-hidden="true">${n > 0 ? '↑' : '↓'}</span>`);
    $('#rstats', view).innerHTML = `
      <div><div class="k">Beginning balance</div><div class="v">${money(begin)}</div><div class="s">${first ? (r === 'ALL' ? 'at the start' : fmtDay(first.day, { month: 'numeric', day: 'numeric', year: 'numeric' })) : ''}</div></div>
      <div><div class="k">Cumulative returns</div><div class="v">${arrow(returns)}${money(Math.abs(returns))}</div><div class="s">${asOf}</div></div>
      <div><div class="k">Rate of return</div><div class="v">${arrow(rate)}${pct(Math.abs(rate), { sign: false })}</div><div class="s">${asOf}</div></div>
      <div><div class="k">Deposits and withdrawals</div><div class="v">${arrow(flows)}${money(Math.abs(flows))}</div><div class="s">${RANGE_LABEL[r].toLowerCase()}</div></div>`;
    drawAreaChart(chartEl, pts.map((q) => ({ y: q.value, day: q.day, live: q.live })), {
      ariaLabel: `Account value, ${RANGE_LABEL[r]}`,
      emptyText: 'Your chart will appear after your first trade',
    });
  };
  loadRange(range);
}

function holdingsTable(p) {
  return `<table class="table">
    <thead><tr><th>Name</th><th class="hide-sm">Shares</th><th class="hide-sm">Price</th><th>Value</th><th>Total gain</th></tr></thead>
    <tbody>
      ${p.positions.map((h) => `<tr data-sym="${esc(h.symbol)}">
        <td><div class="sym">${esc(h.symbol)}</div><div class="nm">${esc(h.name)}</div></td>
        <td class="hide-sm">${shares(h.shares)}</td>
        <td class="hide-sm">${h.priceMissing ? '<span class="faint" title="Price unavailable">—</span>' : price(h.price)}<div class="sub ${tone(h.changePercent)}">${h.changePercent == null ? '' : pct(h.changePercent)}</div></td>
        <td><b>${money(h.value)}</b></td>
        <td><span class="${tone(h.gain)}">${money(h.gain, { sign: true })}</span><div class="sub ${tone(h.gain)}">${h.gainPct == null ? '' : pct(h.gainPct)}</div></td>
      </tr>`).join('')}
    </tbody>
    <tfoot><tr><td>Cash</td><td class="hide-sm"></td><td class="hide-sm"></td><td>${money(p.cash)}</td><td></td></tr></tfoot>
  </table>`;
}

// ---------------------------------------------------------------- stock page
async function viewStock(view, token, symbol) {
  const sym = decodeURIComponent(symbol).toUpperCase();
  let q, p;
  try {
    [q, p] = await Promise.all([api('/quote/' + encodeURIComponent(sym)), api(acctPath() + '/portfolio')]);
  } catch (e) {
    if (token !== state.renderToken) return;
    view.innerHTML = `<div class="empty-state"><b>Couldn't load ${esc(sym)}</b>${esc(e.message)}<br/><br/><a class="btn ghost small" href="#/">Back to portfolio</a></div>`;
    return;
  }
  if (token !== state.renderToken) return;
  const pos = p.positions.find((x) => x.symbol === q.symbol);
  const typeLabel = { EQUITY: 'Stock', ETF: 'ETF', MUTUALFUND: 'Mutual fund', INDEX: 'Index', CRYPTOCURRENCY: 'Crypto' }[q.quoteType] || q.quoteType || '';
  const s = q.stats || {};
  const statList = [
    ['Open', s.open != null && price(s.open)],
    ['Day high', s.dayHigh != null && price(s.dayHigh)],
    ['Day low', s.dayLow != null && price(s.dayLow)],
    ['52-week high', s.fiftyTwoWeekHigh != null && price(s.fiftyTwoWeekHigh)],
    ['52-week low', s.fiftyTwoWeekLow != null && price(s.fiftyTwoWeekLow)],
    ['Volume', s.volume != null && compact(s.volume)],
    ['Market cap', s.marketCap != null && '$' + compact(s.marketCap)],
    ['P/E ratio', s.peRatio != null && s.peRatio.toFixed(2)],
    ['Dividend yield', s.dividendYield != null && pct(s.dividendYield, { sign: false })],
  ].filter(([, v]) => v);

  view.innerHTML = `
    <div class="grid">
      <div>
        <div class="stock-head">
          <div class="sym">${esc(q.symbol)}${typeLabel ? `<span class="badge">${esc(typeLabel.toUpperCase())}</span>` : ''}${q.exchange ? `<span class="faint" style="font-weight:500"> · ${esc(q.exchange)}</span>` : ''}</div>
          <h1>${esc(q.name)}</h1>
        </div>
        <div class="hero-value" id="hv">${price(q.price)}</div>
        <div class="hero-change" id="hc"></div>
        <div class="chart" id="chart"></div>
        <div class="ranges" id="ranges"></div>
        <button class="btn block buy show-sm" id="jump-trade" style="margin-top:16px">Trade ${esc(q.symbol)}</button>
        ${pos ? `
          <div class="section-title">${isAdmin() ? possessive(esc(state.account)) : 'Your'} position</div>
          <div class="stats">
            <div class="stat"><div class="k">Shares</div><div class="v">${shares(pos.shares)}</div></div>
            <div class="stat"><div class="k">Market value</div><div class="v">${money(pos.value)}</div></div>
            <div class="stat"><div class="k">Average cost</div><div class="v">${price(pos.avgCost)}</div></div>
            <div class="stat"><div class="k">Total return</div><div class="v ${tone(pos.gain)}">${money(pos.gain, { sign: true })}</div><div class="s ${tone(pos.gain)}">${pos.gainPct == null ? '' : pct(pos.gainPct)}</div></div>
            <div class="stat"><div class="k">Today's return</div><div class="v ${tone(pos.dayChange)}">${money(pos.dayChange, { sign: true })}</div></div>
            <div class="stat"><div class="k">Share of portfolio</div><div class="v">${p.totals.value > 0 ? pct(pos.value / p.totals.value, { sign: false }) : '—'}</div></div>
          </div>` : ''}
        ${statList.length ? `<div class="section-title">Key stats</div><div class="stats">${statList.map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v" style="font-size:16px">${v}</div></div>`).join('')}</div>` : ''}
        <p class="note" style="margin-top:18px">${q.marketState && q.marketState !== 'REGULAR' ? 'The market is closed right now, so trades use the latest price. ' : ''}${q.quoteType === 'MUTUALFUND' ? 'Mutual fund prices update once a day after the market closes. ' : ''}Prices from Yahoo Finance and may be delayed.</p>
      </div>
      <aside class="side"><div class="card order" id="order"></div></aside>
    </div>`;

  $('#jump-trade', view).addEventListener('click', () => { $('#order', view).scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#amt', view)?.focus({ preventScroll: true }); });

  // Chart
  const chartEl = $('#chart', view), hv = $('#hv', view), hc = $('#hc', view);
  let rangeSeq = 0;
  const loadRange = async (r) => {
    const mySeq = ++rangeSeq;
    store.set('cap.srange', r);
    let c;
    try { c = await api(`/chart/${encodeURIComponent(q.symbol)}?range=${r}`); } catch { c = { points: [] }; }
    if (token !== state.renderToken || mySeq !== rangeSeq) return;
    const pts = c.points;
    const base = r === '1D' ? q.previousClose ?? c.baseline : pts[0]?.close ?? c.baseline;
    const lastPx = r === '1D' || !pts.length ? q.price : pts[pts.length - 1].close;
    const ch = (v) => (base ? v - base : 0);
    const label = (v, l) => `<span class="${tone(ch(v))}">${money(ch(v), { sign: true })} (${pct(base ? ch(v) / base : 0)})</span> <span class="lbl">${l}</span>`;
    const finalPx = r === '1D' ? q.price : lastPx;
    const up = ch(finalPx) >= 0;
    hc.innerHTML = label(finalPx, RANGE_LABEL[r]);
    rangeButtons($('#ranges', view), ['1D', '1W', '1M', '3M', '1Y', '5Y'], r, up, loadRange);
    const fmtT = (t) => (c.intraday
      ? new Date(t).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', ...(r === '1W' ? { month: 'short', day: 'numeric' } : {}) })
      : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }));
    drawChart(chartEl, pts.map((x) => ({ y: x.close, label: fmtT(x.t) })), {
      up,
      baseline: base,
      slots: r === '1D' ? 78 : 0,
      ariaLabel: `${q.symbol} price, ${RANGE_LABEL[r]}`,
      onHover: (pt) => {
        if (!pt) { hv.textContent = price(q.price); hc.innerHTML = label(finalPx, RANGE_LABEL[r]); return; }
        hv.textContent = price(pt.y);
        hc.innerHTML = label(pt.y, pt.label);
      },
    });
  };
  loadRange(store.get('cap.srange') || '1D');

  orderPanel($('#order', view), {
    quote: q,
    position: pos,
    cash: p.cash,
    onDone: () => route(),
  });
}

function orderPanel(el, { quote, position, cash, onDone }) {
  const canBuy = quote.tradable !== false && quote.usd !== false;
  let side = canBuy ? 'buy' : 'sell';
  let amount = '';
  let all = false;

  const maxFor = () => (side === 'buy' ? Math.floor(cash * 100) / 100 : position ? Math.floor(position.value * 100) / 100 : 0);
  const value = () => (all && position ? position.value : Number(amount) || 0);
  const estShares = () => (all && position ? position.shares : value() / quote.price);
  const problem = () => {
    const v = value();
    if (!v) return '';
    if (v < 0.01) return 'The smallest order is $0.01.';
    if (side === 'buy' && v > cash + 0.001) return `Not enough cash — buying power is ${money(cash)}.`;
    if (side === 'sell' && !all && v > (position?.value || 0) + 0.005) return `You have ${money(position?.value || 0)} of ${quote.symbol}.`;
    return '';
  };

  const renderEdit = () => {
    if (!canBuy && !position) {
      el.innerHTML = `<h3>Trade ${esc(quote.symbol)}</h3><p class="note">${quote.usd === false ? 'Only US-dollar securities can be traded on CAP Brokerage.' : `This kind of security (${esc(quote.quoteType || 'unknown')}) can't be bought on CAP Brokerage.`}</p>`;
      return;
    }
    el.innerHTML = `
      <div class="seg" role="tablist">
        <button class="buy ${side === 'buy' ? 'active' : ''}" data-side="buy" ${canBuy ? '' : 'disabled'} role="tab" aria-selected="${side === 'buy'}">Buy</button>
        <button class="sell ${side === 'sell' ? 'active' : ''}" data-side="sell" ${position ? '' : 'disabled'} role="tab" aria-selected="${side === 'sell'}" title="${position ? '' : `You don't own any ${esc(quote.symbol)}`}">Sell</button>
      </div>
      <label class="field" style="margin-bottom:0">
        <span class="sr-only">Amount in dollars</span>
        <div class="money-input"><span>$</span><input id="amt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${all && position ? position.value.toFixed(2) : esc(amount)}" aria-label="Amount in dollars" /></div>
      </label>
      <div class="chips">
        ${side === 'buy'
          ? ['5', '10', '25'].map((v) => `<button class="chip" data-amt="${v}">$${v}</button>`).join('') + `<button class="chip" data-amt="max">Max</button>`
          : `<button class="chip" data-frac="0.25">25%</button><button class="chip" data-frac="0.5">50%</button><button class="chip" data-all="1">Sell all</button>`}
      </div>
      <div class="rows" id="calc"></div>
      <div class="error" id="err"></div>
      <button class="btn block ${side}" id="review" disabled>Review order</button>`;
    $$('[data-side]', el).forEach((b) => b.addEventListener('click', () => { side = b.dataset.side; amount = ''; all = false; renderEdit(); $('#amt', el).focus(); }));
    const input = $('#amt', el);
    input.addEventListener('input', () => {
      all = false;
      amount = input.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').replace(/(\.\d{2})\d+/, '$1');
      if (input.value !== amount) input.value = amount;
      update();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('#review', el).disabled) renderReview(); });
    $$('.chip', el).forEach((c) => c.addEventListener('click', () => {
      if (c.dataset.all) { all = true; amount = ''; input.value = position.value.toFixed(2); }
      else if (c.dataset.frac) { all = false; amount = (Math.floor(position.value * Number(c.dataset.frac) * 100) / 100).toFixed(2); input.value = amount; }
      else { all = false; amount = c.dataset.amt === 'max' ? maxFor().toFixed(2) : c.dataset.amt; input.value = amount; }
      update();
    }));
    $('#review', el).addEventListener('click', renderReview);
    update();
  };

  const update = () => {
    const err = problem();
    $('#calc', el).innerHTML = `
      <div class="row"><span class="k">Price</span><span class="v">${price(quote.price)}</span></div>
      <div class="row"><span class="k">Estimated shares</span><span class="v">${value() ? shares(estShares()) : '—'}</span></div>
      ${side === 'buy'
        ? `<div class="row"><span class="k">Buying power</span><span class="v">${money(cash)}</span></div>`
        : `<div class="row"><span class="k">You own</span><span class="v">${shares(position.shares)} sh · ${money(position.value)}</span></div>`}`;
    $('#err', el).textContent = err;
    $('#review', el).disabled = !value() || Boolean(err);
  };

  const renderReview = () => {
    const v = value();
    const after = side === 'buy' ? cash - v : cash + v;
    el.innerHTML = `
      <div class="eyebrow">${side === 'buy' ? 'Buy order' : 'Sell order'}</div>
      <div class="confirm-title">${side === 'buy' ? 'Buy' : 'Sell'} ${all ? 'all your' : money(v) + ' of'} ${esc(quote.symbol)}</div>
      <div class="rows">
        <div class="row"><span class="k">Price (about)</span><span class="v">${price(quote.price)}</span></div>
        <div class="row"><span class="k">Shares (about)</span><span class="v">${shares(estShares())}</span></div>
        <div class="row"><span class="k">${side === 'buy' ? 'Cost' : 'You get'}</span><span class="v">${money(v)}</span></div>
        <div class="row total"><span class="k">Cash after</span><span class="v">${money(after)}</span></div>
      </div>
      <p class="note">Your order fills right away at the current market price.</p>
      <div class="error" id="err"></div>
      <button class="btn block ${side}" id="place">${side === 'buy' ? 'Buy' : 'Sell'} ${esc(quote.symbol)}</button>
      <button class="btn block ghost" id="back" style="margin-top:8px">Edit</button>`;
    $('#back', el).addEventListener('click', renderEdit);
    $('#place', el).addEventListener('click', async () => {
      const btn = $('#place', el);
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" style="width:18px;height:18px;border-width:2px;border-top-color:#fff"></span>';
      try {
        const r = await api(acctPath() + '/trades', { method: 'POST', body: { side, symbol: quote.symbol, amount: all ? undefined : v, all } });
        renderDone(r.tx);
      } catch (e) {
        btn.disabled = false;
        btn.textContent = 'Try again';
        $('#err', el).textContent = e.message;
      }
    });
  };

  const renderDone = (tx) => {
    el.innerHTML = `
      <div class="done">
        <div class="check">${ICON.check}</div>
        <div class="confirm-title">Order filled</div>
        <p class="muted">${tx.type === 'BUY' ? 'Bought' : 'Sold'} ${shares(tx.shares)} share${tx.shares === 1 ? '' : 's'} of ${esc(tx.symbol)} at ${price(tx.price)} for ${money(tx.amount)}.</p>
        <button class="btn block" id="ok">Done</button>
      </div>`;
    $('#ok', el).addEventListener('click', onDone);
    toast(`${tx.type === 'BUY' ? 'Bought' : 'Sold'} ${money(tx.amount)} of ${tx.symbol}`);
  };

  renderEdit();
}

// ---------------------------------------------------------------- activity
const ACT = {
  BUY: (t) => ({ ic: 'B', cls: 'buy', title: `Bought <a href="#/stock/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a>`, detail: `${shares(t.shares)} shares at ${price(t.price)}`, amt: money(t.amount), amtCls: '' }),
  SELL: (t) => ({ ic: 'S', cls: 'sell', title: `Sold <a href="#/stock/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a>`, detail: `${shares(t.shares)} shares at ${price(t.price)}`, amt: money(t.amount), amtCls: '' }),
  DEPOSIT: (t) => ({ ic: '$', cls: 'cash', title: 'Money added', detail: '', amt: '+' + money(t.amount), amtCls: 'up' }),
  WITHDRAWAL: (t) => ({ ic: '$', cls: 'cash', title: 'Money withdrawn', detail: '', amt: '−' + money(t.amount), amtCls: 'down' }),
  OPENING: (t) => ({ ic: '★', cls: '', title: `Starting shares of <a href="#/stock/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a>`, detail: `${shares(t.shares)} shares · cost ${money(t.amount)}`, amt: money(t.amount), amtCls: '' }),
  DIVIDEND: (t) => ({ ic: 'D', cls: 'cash', title: `Dividend${t.symbol ? ' from ' + esc(t.symbol) : ''}`, detail: '', amt: '+' + money(t.amount), amtCls: 'up' }),
  SPLIT: (t) => ({ ic: '×', cls: '', title: `<a href="#/stock/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a> stock split${t.ratio ? ` ${splitLabel(t.ratio)}` : ''}`, detail: `${t.shares >= 0 ? '+' : '−'}${shares(Math.abs(t.shares))} shares · nothing was bought or sold`, amt: '', amtCls: '', hideNote: true }),
  ADJUST: (t) => {
    const parts = [];
    if (t.shares) parts.push(`${t.shares > 0 ? '+' : '−'}${shares(Math.abs(t.shares))} shares`);
    if (t.cost) parts.push(`cost basis ${money(t.cost, { sign: true })}`);
    return { ic: '✎', cls: '', title: `Correction${t.symbol ? ` to <a href="#/stock/${encodeURIComponent(t.symbol)}">${esc(t.symbol)}</a>` : ' to cash'}`, detail: parts.join(', '), amt: t.amount ? money(t.amount, { sign: true }) : '', amtCls: tone(t.amount || 0) };
  },
};
const splitLabel = (r) => (r >= 1 ? `${+r.toFixed(4)}-for-1` : `1-for-${+(1 / r).toFixed(4)}`);

async function viewActivity(view, token) {
  const items = await api(acctPath() + '/activity');
  if (token !== state.renderToken) return;
  const groups = new Map();
  for (const t of items) {
    if (!groups.has(t.day)) groups.set(t.day, []);
    groups.get(t.day).push(t);
  }
  view.innerHTML = `<div style="max-width:760px">
    <h1 class="page-title">${isAdmin() ? esc(possessive(state.account)) + ' activity' : 'Activity'}</h1>
    ${items.length ? [...groups].map(([day, list]) => `
      <div class="day-group">
        <div class="day-label">${fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</div>
        ${list.map((t) => {
          const a = (ACT[t.type] || (() => ({ ic: '?', cls: '', title: esc(t.type), detail: '', amt: money(t.amount), amtCls: '' })))(t);
          const autoNote = /^(Bought|Sold|Imported from|Demo data)/.test(t.note);
          const bits = [a.detail, t.note && !autoNote && !a.hideNote ? esc(t.note) : '', fmtClock(t.time), t.byName ? 'by ' + esc(t.byName) : ''].filter(Boolean);
          return `<div class="act"><div class="ic ${a.cls}" aria-hidden="true">${a.ic}</div><div class="main"><div class="t">${a.title}</div><div class="d">${bits.join(' · ')}</div></div><div class="amt ${a.amtCls}">${a.amt}</div></div>`;
        }).join('')}
      </div>`).join('') : `<div class="empty-state"><b>No activity yet</b>Trades and money transfers will show up here.</div>`}</div>`;
}

// ---------------------------------------------------------------- family (parents)
async function viewFamily(view, token) {
  const list = await api('/overview');
  if (token !== state.renderToken) return;
  const total = list.reduce((s, a) => s + a.totals.value, 0);
  view.innerHTML = `
    <h1 class="page-title">Family</h1>
    <div class="eyebrow">All accounts</div>
    <div class="hero-value" style="margin-bottom:24px">${money(total)}</div>
    ${list.length ? `<div class="family">${list.map((a) => `
      <div class="card" data-acct="${esc(a.account)}" tabindex="0" role="button" aria-label="Open ${esc(a.account)}">
        <div class="name">${esc(a.account)}</div>
        <div class="val">${money(a.totals.value)}</div>
        <div class="${tone(a.totals.dayChange)}" style="font-weight:600">${money(a.totals.dayChange, { sign: true })} (${pct(a.totals.dayChangePct)}) <span class="muted" style="font-weight:500">today</span></div>
        <div class="rows" style="margin-bottom:0">
          <div class="row"><span class="k">Total gain</span><span class="v ${tone(a.totals.allTimeGain)}">${money(a.totals.allTimeGain, { sign: true })}${a.totals.allTimeGainPct == null ? '' : ` (${pct(a.totals.allTimeGainPct)})`}</span></div>
          <div class="row"><span class="k">Money added</span><span class="v">${money(a.totals.netDeposits)}</span></div>
          <div class="row"><span class="k">Cash</span><span class="v">${money(a.cash)}</span></div>
          <div class="row"><span class="k">Holdings</span><span class="v">${a.positions}</span></div>
        </div>
      </div>`).join('')}</div>` : `<div class="empty-state"><b>No accounts yet</b>Go to <a href="#/setup">Setup</a> to add the kids and import their current holdings.</div>`}`;
  $$('[data-acct]', view).forEach((c) => {
    const open = () => { setAccount(c.dataset.acct); location.hash = '#/'; };
    c.addEventListener('click', open);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

// ---------------------------------------------------------------- transfers & corrections (parents)
const cleanMoney = (v, signed = false) => {
  let x = String(v).replace(signed ? /[^0-9.\-]/g : /[^0-9.]/g, '');
  if (signed) x = x.replace(/(?!^)-/g, '');
  return x.replace(/(\..*)\./g, '$1').replace(/(\.\d{2})\d+/, '$1');
};

async function viewTransfers(view, token) {
  let mode = 'in'; // in | out | fix
  let fixKind = 'cash';
  let account = state.account;
  let snap = null; // current portfolio for the selected account
  view.innerHTML = `
    <div style="max-width:520px;margin:0 auto">
      <h1 class="page-title">Transfers</h1>
      <div class="card" id="tcard"></div>
    </div>`;
  const card = $('#tcard', view);
  const loadAccount = async () => {
    snap = null;
    try {
      snap = await api('/accounts/' + encodeURIComponent(account) + '/portfolio');
    } catch (e) {
      $('#terr', card) && ($('#terr', card).textContent = e.message);
      return;
    }
    const el = $('#curcash', card);
    if (el) el.textContent = money(snap.cash);
    validate();
  };

  const read = () => ({
    amount: Number($('#tamt', card)?.value) || 0,
    note: $('#tnote', card)?.value.trim() || '',
    cashChange: Number($('#fcash', card)?.value) || 0,
    symbol: ($('#fsym', card)?.value || '').trim().toUpperCase(),
    sharesChange: Number($('#fsh', card)?.value) || 0,
    costChange: Number($('#fcost', card)?.value) || 0,
  });

  const validate = () => {
    const v = read();
    let err = '';
    let ok = snap != null;
    if (mode === 'in') ok &&= v.amount > 0;
    if (mode === 'out') {
      ok &&= v.amount > 0;
      if (snap && v.amount > snap.cash + 0.001) err = `Only ${money(snap.cash)} cash is available. Sell some investments first.`;
    }
    if (mode === 'fix') {
      ok &&= Boolean(v.note);
      if (fixKind === 'cash') {
        ok &&= v.cashChange !== 0;
        if (snap && snap.cash + v.cashChange < -0.005) err = `That would leave ${money(snap.cash + v.cashChange)} cash.`;
      } else {
        ok &&= Boolean(v.symbol) && (v.sharesChange !== 0 || v.costChange !== 0);
        const have = snap?.positions.find((p) => p.symbol === v.symbol)?.shares || 0;
        if (v.symbol && have + v.sharesChange < -1e-7) err = `That would leave ${shares(have + v.sharesChange)} shares of ${v.symbol}.`;
      }
    }
    $('#terr', card).textContent = err;
    $('#treview', card).disabled = !ok || Boolean(err);
  };

  const edit = () => {
    const holdingOpts = (snap?.positions || []).map((p) => `<option value="${esc(p.symbol)}">${esc(p.symbol)} — ${shares(p.shares)} sh, cost ${money(p.cost)}</option>`).join('');
    card.innerHTML = `
      <div class="field"><label for="tacct">Account</label>
        <select class="input" id="tacct">${state.me.accounts.map((a) => `<option ${a === account ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div>
      <div class="seg">
        <button data-mode="in" class="${mode === 'in' ? 'active' : ''}">Add money</button>
        <button data-mode="out" class="${mode === 'out' ? 'active' : ''}">Withdraw</button>
        <button data-mode="fix" class="${mode === 'fix' ? 'active' : ''}">Correction</button>
      </div>
      ${mode === 'fix' ? `
        <p class="note" style="margin-top:0">Fix a mistake without it counting as a gain or loss. Corrections show up in the account's activity with your note.</p>
        <div class="field"><label for="fkind">What needs fixing?</label>
          <select class="input" id="fkind"><option value="cash" ${fixKind === 'cash' ? 'selected' : ''}>Cash balance</option><option value="shares" ${fixKind === 'shares' ? 'selected' : ''}>Shares or cost of a holding</option></select></div>
        ${fixKind === 'cash'
          ? `<div class="field"><label for="fcash">Change in cash (use − to remove)</label><input class="input" id="fcash" inputmode="decimal" placeholder="e.g. 2.50 or -2.50" autocomplete="off" /></div>`
          : `<div class="field"><label for="fsym">Symbol</label><input class="input" id="fsym" list="fsyms" placeholder="e.g. VGT" autocomplete="off" style="text-transform:uppercase" /><datalist id="fsyms">${holdingOpts}</datalist></div>
             <div class="field"><label for="fsh">Change in shares (use − to remove)</label><input class="input" id="fsh" inputmode="decimal" placeholder="e.g. 0.2122 or -0.01" autocomplete="off" /></div>
             <div class="field"><label for="fcost">Change in cost basis, $ (optional)</label><input class="input" id="fcost" inputmode="decimal" placeholder="0" autocomplete="off" /></div>`}
        <div class="field"><label for="tnote">What happened? (required)</label><input class="input" id="tnote" maxlength="200" placeholder="e.g. Fixed share count from the old spreadsheet" /></div>`
      : `
        <div class="field"><label for="tamt">Amount</label><div class="money-input"><span>$</span><input id="tamt" inputmode="decimal" placeholder="0.00" autocomplete="off" /></div></div>
        <div class="field"><label for="tnote">Note (optional)</label><input class="input" id="tnote" maxlength="200" placeholder="${mode === 'in' ? 'Allowance, birthday gift, chores…' : 'Cashed out for…'}" /></div>`}
      <div class="rows"><div class="row"><span class="k">Current cash in ${esc(account)}</span><span class="v" id="curcash">${snap ? money(snap.cash) : '…'}</span></div></div>
      <div class="error" id="terr"></div>
      <button class="btn block" id="treview" disabled>Review</button>`;
    $('#tacct', card).addEventListener('change', async (e) => { account = e.target.value; await loadAccount(); edit(); });
    $$('[data-mode]', card).forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; edit(); }));
    $('#fkind', card)?.addEventListener('change', (e) => { fixKind = e.target.value; edit(); });
    for (const [id, signed] of [['tamt', false], ['fcash', true], ['fsh', true], ['fcost', true]]) {
      const el = $('#' + id, card);
      el?.addEventListener('input', () => { el.value = id === 'fsh' ? el.value.replace(/[^0-9.\-]/g, '') : cleanMoney(el.value, signed); validate(); });
    }
    $('#fsym', card)?.addEventListener('input', validate);
    $('#tnote', card).addEventListener('input', validate);
    $('#treview', card).addEventListener('click', () => review(read()));
    validate();
  };

  const review = (v) => {
    let title, rows = '', after = snap.cash;
    if (mode === 'in' || mode === 'out') {
      title = `${mode === 'in' ? 'Add' : 'Withdraw'} ${money(v.amount)} ${mode === 'in' ? 'to' : 'from'} ${esc(account)}`;
      after = mode === 'in' ? snap.cash + v.amount : snap.cash - v.amount;
    } else if (fixKind === 'cash') {
      title = `Correct ${esc(possessive(account))} cash by ${money(v.cashChange, { sign: true })}`;
      after = snap.cash + v.cashChange;
    } else {
      const have = snap.positions.find((p) => p.symbol === v.symbol);
      title = `Correct ${esc(possessive(account))} ${esc(v.symbol)}`;
      rows += `<div class="row"><span class="k">Shares</span><span class="v">${shares(have?.shares || 0)} → ${shares((have?.shares || 0) + v.sharesChange)}</span></div>`;
      if (v.costChange) rows += `<div class="row"><span class="k">Cost basis</span><span class="v">${money(have?.cost || 0)} → ${money((have?.cost || 0) + v.costChange)}</span></div>`;
    }
    card.innerHTML = `
      <div class="eyebrow">${mode === 'fix' ? 'Correction' : mode === 'in' ? 'Add money' : 'Withdraw'}</div>
      <div class="confirm-title" style="font-size:22px;font-weight:750;margin:4px 0 8px">${title}</div>
      <div class="rows">
        ${v.note ? `<div class="row"><span class="k">Note</span><span class="v">${esc(v.note)}</span></div>` : ''}
        ${rows}
        <div class="row"><span class="k">Cash now</span><span class="v">${money(snap.cash)}</span></div>
        <div class="row total"><span class="k">Cash after</span><span class="v">${money(after)}</span></div>
      </div>
      <div class="error" id="terr"></div>
      <button class="btn block" id="tgo">Confirm</button>
      <button class="btn block ghost" id="tback" style="margin-top:8px">Edit</button>`;
    $('#tback', card).addEventListener('click', edit);
    $('#tgo', card).addEventListener('click', async () => {
      const b = $('#tgo', card);
      b.disabled = true;
      try {
        const base = '/accounts/' + encodeURIComponent(account);
        if (mode === 'fix') {
          await api(base + '/adjustments', { method: 'POST', body: { kind: fixKind, note: v.note, cashChange: v.cashChange, symbol: v.symbol, sharesChange: v.sharesChange, costChange: v.costChange } });
        } else {
          await api(base + '/transfers', { method: 'POST', body: { direction: mode, amount: v.amount, note: v.note } });
        }
        card.innerHTML = `<div class="done"><div class="check">${ICON.check}</div><div class="confirm-title">Done</div>
          <p class="muted">${title}.</p>
          <button class="btn block" id="tview">View ${esc(possessive(account))} portfolio</button>
          <button class="btn block ghost" id="tmore" style="margin-top:8px">Make another change</button></div>`;
        toast(mode === 'fix' ? 'Correction saved' : 'Transfer complete');
        $('#tview', card).addEventListener('click', () => { setAccount(account); location.hash = '#/'; });
        $('#tmore', card).addEventListener('click', async () => { await loadAccount(); edit(); });
      } catch (e) {
        b.disabled = false;
        $('#terr', card).textContent = e.message;
      }
    });
  };
  edit();
  if (account) { await loadAccount(); if (token === state.renderToken) edit(); }
}

// ---------------------------------------------------------------- setup (parents)
async function viewSetup(view, token) {
  const s = await api('/setup');
  if (token !== state.renderToken) return;
  const sheet = s.sheet;
  const today = new Date().toLocaleDateString('en-CA');
  const firstDate = s.proposals.map((p) => p.firstDate).filter(Boolean).sort()[0];
  const problems = s.checks.filter((c) => c.warnings.length || c.differences.length);
  view.innerHTML = `
    <h1 class="page-title">Setup</h1>
    <div class="stack">
      <div class="card" id="people">
        <h3>People</h3>
        <p class="note" style="margin-top:0">Only these Google accounts can sign in. Kids see only their own account; parents see everything.</p>
        <table class="setup-table">
          <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Account</th><th></th></tr></thead>
          <tbody>
            ${s.envAdmins.filter((e) => !s.users.some((u) => u.email === e)).map((e) => `<tr><td>${esc(e)}</td><td class="muted">—</td><td>Parent</td><td class="muted">all</td><td class="note">set in ADMIN_EMAILS</td></tr>`).join('')}
            ${s.users.map((u) => `<tr data-email="${esc(u.email)}"><td>${esc(u.email)}</td><td>${esc(u.name)}</td><td>${u.role === 'admin' ? 'Parent' : 'Child'}</td><td>${u.role === 'admin' ? '<span class="muted">all</span>' : esc(u.account)}</td>
              <td style="text-align:right;white-space:nowrap"><button class="btn link" data-edit>Edit</button> &nbsp;<button class="btn link" data-del style="color:var(--down)">Remove</button></td></tr>`).join('')}
          </tbody>
        </table>
        <form id="uform" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:16px;align-items:end">
          <div class="field" style="margin:0"><label for="uemail">Google email</label><input class="input" id="uemail" type="email" required placeholder="kid@gmail.com" /></div>
          <div class="field" style="margin:0"><label for="uname">Name</label><input class="input" id="uname" placeholder="Connor" /></div>
          <div class="field" style="margin:0"><label for="urole">Role</label><select class="input" id="urole"><option value="child">Child</option><option value="admin">Parent</option></select></div>
          <div class="field" style="margin:0" id="uacct-wrap"><label for="uacct">Account</label><input class="input" id="uacct" list="accts" placeholder="Connor" /><datalist id="accts">${s.accounts.map((a) => `<option value="${esc(a)}">`).join('')}</datalist></div>
          <button class="btn" type="submit">Save person</button>
        </form>
        <div class="error" id="uerr"></div>
      </div>

      ${s.proposals.length ? `
      <div class="card" id="import">
        <h3>Import from your old spreadsheet tabs</h3>
        <p class="note">This reads the holdings table (Stock / Shares) at the top of each child's tab and records each one as <b>starting shares</b>. <b>Cost</b> is what the shares count as having cost, and gains are measured from it. It's estimated from the dollar amounts in the Transaction History column (buys minus sells); where that isn't possible it uses shares × the price in the old tab, which means zero gain so far. Check the numbers before importing — afterwards, fix mistakes with a Correction on the Transfers page.</p>
        <div class="field" style="max-width:220px;margin-bottom:4px"><label for="odate">Date for starting shares</label><input class="input" type="date" id="odate" value="${today}" /></div>
        ${firstDate ? `<p class="note" style="margin-top:0">The old history starts ${fmtDay(firstDate)}. <button class="btn link" id="use-first">Use that date</button> to make the "All" chart reach back that far (it will assume today's shares were held the whole time).</p>` : ''}
        ${s.proposals.map((p, pi) => `
          <div style="margin:18px 0 6px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <b>Tab “${esc(p.tab.trim())}”</b> → account <input class="input" style="width:140px;padding:6px 8px" data-acct="${pi}" value="${esc(p.account)}" />
            ${p.alreadyImported ? '<span class="tag ok">already imported</span>' : ''}
          </div>
          ${p.rows.length ? `<div class="table-wrap"><table class="setup-table"><thead><tr><th></th><th>Symbol</th><th class="num">Shares</th><th class="num">Cost</th><th class="num">Price now</th><th class="num">Value now</th></tr></thead><tbody>
            ${p.rows.map((r) => `<tr data-p="${pi}">
              <td><input type="checkbox" class="inc" ${p.alreadyImported ? '' : 'checked'} aria-label="Include ${esc(r.symbol)}" /></td>
              <td><input class="input sym" value="${esc(r.symbol)}" style="width:90px" />${r.originalSymbol.toUpperCase() !== r.symbol ? `<div class="note">was “${esc(r.originalSymbol)}”</div>` : ''}${r.found ? '' : '<div class="tag bad">not found</div>'}</td>
              <td class="num"><input class="input sh" value="${r.shares}" style="width:130px;text-align:right" aria-label="Shares of ${esc(r.symbol)}" />${(r.splits || []).map((sp) => `<div class="note split-note" data-day="${sp.day}" data-ratio="${sp.ratio}" data-label="${esc(sp.label)}" data-sym="${esc(r.symbol)}" style="color:var(--down)"></div>`).join('')}</td>
              <td class="num"><input class="input cost" value="${r.cost ?? ''}" style="width:100px;text-align:right" aria-label="Cost for ${esc(r.symbol)}" /><div class="note">${r.costSource === 'history' ? 'from history' : r.costSource === 'price' ? 'shares × old price' : 'unknown'}</div></td>
              <td class="num">${r.livePrice != null ? price(r.livePrice) : '—'}</td>
              <td class="num val" data-px="${r.livePrice ?? ''}">${r.livePrice != null ? money(r.livePrice * r.shares) : '—'}</td>
            </tr>`).join('')}</tbody></table></div>` : '<div class="note">No holdings found in this tab.</div>'}
        `).join('')}
        <div class="error" id="imp-err"></div>
        <button class="btn" id="do-import" style="margin-top:12px">Import selected</button>
      </div>` : ''}

      <div class="card">
        <h3>Spreadsheet copy</h3>
        ${sheet ? `
          <div class="rows">
            <div class="row"><span class="k">Spreadsheet</span><span class="v">${sheet.url ? `<a href="${esc(sheet.url)}" target="_blank" rel="noopener">${esc(sheet.title || 'Open')}</a>` : esc(sheet.title)}</span></div>
            <div class="row"><span class="k">Last updated</span><span class="v">${sheet.lastSync ? new Date(sheet.lastSync).toLocaleString() : 'not since the app started'}</span></div>
          </div>
          ${sheet.error || sheet.lastError ? `<div class="error">${esc(sheet.error || sheet.lastError)}</div>` : ''}
          <p class="note">After every change the app rewrites the <b>People</b>, <b>Transactions</b> and <b>Holdings</b> tabs, so you can see everything in Sheets. They're a read-only copy — edits there are overwritten. Your original tabs aren't touched.</p>
          <button class="btn ghost small" id="sync">Update the spreadsheet now</button>`
        : `<p class="note">No spreadsheet is connected (SPREADSHEET_ID isn't set), so no copy is kept.</p>`}
      </div>

      <div class="card">
        <h3>Account check</h3>
        ${s.checks.length ? `<p class="note" style="margin-top:0">Each account's balances are compared with its full transaction history.</p>
          <div class="rows">${s.checks.map((c) => `<div class="row"><span class="k">${esc(c.account)} · ${c.transactions} transactions</span><span class="v">${c.warnings.length || c.differences.length ? '<span class="tag bad">needs attention</span>' : '<span class="tag ok">OK</span>'}</span></div>`).join('')}</div>
          ${problems.map((c) => `<div style="margin-top:10px"><b>${esc(c.account)}</b><ul class="warn-list">${[...c.differences, ...c.warnings].map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
            ${c.differences.length ? `<button class="btn ghost small" data-rebuild="${esc(c.account)}">Recalculate ${esc(c.account)} from history</button>` : ''}</div>`).join('')}`
        : '<p class="note">No accounts yet.</p>'}
      </div>
    </div>`;

  // People
  const form = $('#uform', view);
  const roleSel = $('#urole', view);
  const syncRole = () => ($('#uacct-wrap', view).style.visibility = roleSel.value === 'child' ? 'visible' : 'hidden');
  roleSel.addEventListener('change', syncRole);
  syncRole();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/users', { method: 'POST', body: { email: $('#uemail', view).value, name: $('#uname', view).value, role: roleSel.value, account: $('#uacct', view).value } });
      toast('Saved');
      state.me = await api('/me');
      if (!state.account && state.me.accounts[0]) setAccount(state.me.accounts[0]);
      renderShell();
      route();
    } catch (err) {
      $('#uerr', view).textContent = err.message;
    }
  });
  $$('[data-edit]', view).forEach((b) => b.addEventListener('click', () => {
    const u = s.users.find((x) => x.email === b.closest('tr').dataset.email);
    $('#uemail', view).value = u.email;
    $('#uname', view).value = u.name;
    roleSel.value = u.role;
    $('#uacct', view).value = u.account || '';
    syncRole();
    $('#uemail', view).focus();
  }));
  $$('[data-del]', view).forEach((b) => b.addEventListener('click', async () => {
    const email = b.closest('tr').dataset.email;
    if (!confirm(`Remove ${email}? They won't be able to sign in. Their account and history are kept.`)) return;
    try {
      await api('/users/' + encodeURIComponent(email), { method: 'DELETE' });
      toast('Removed');
      route();
    } catch (err) {
      $('#uerr', view).textContent = err.message;
    }
  }));

  // Import
  const revalue = (tr) => {
    const cell = $('.val', tr);
    if (cell.dataset.px) cell.textContent = money(Number(cell.dataset.px) * Number($('.sh', tr).value || 0));
  };
  $$('tr[data-p] .sh', view).forEach((input) => input.addEventListener('input', () => revalue(input.closest('tr'))));
  // Splits: if the starting date is before a split, the app records the split
  // itself, so the share count must be the pre-split one. If the date is after
  // the split, a pre-split count has to be multiplied here.
  const refreshSplits = () => {
    const date = $('#odate', view)?.value || today;
    $$('.split-note', view).forEach((n) => {
      const tr = n.closest('tr');
      const input = $('.sh', tr);
      const ratio = Number(n.dataset.ratio);
      const applied = Number(input.dataset.multiplied || 1);
      if (date < n.dataset.day) {
        if (applied !== 1) { input.value = String(+(Number(input.value) / applied).toPrecision(12)); input.dataset.multiplied = '1'; revalue(tr); }
        n.style.color = 'var(--muted)';
        n.innerHTML = `${esc(n.dataset.sym)} split ${esc(n.dataset.label)} on ${fmtDay(n.dataset.day)}, after the starting date, so the app will record the split itself. Enter the share count from before the split.`;
      } else if (applied !== 1) {
        n.style.color = 'var(--muted)';
        n.innerHTML = `Multiplied by ${ratio} for the ${esc(n.dataset.label)} split on ${fmtDay(n.dataset.day)}. <button class="btn link" data-undo>Undo</button>`;
      } else {
        n.style.color = 'var(--down)';
        n.innerHTML = `${esc(n.dataset.sym)} split ${esc(n.dataset.label)} on ${fmtDay(n.dataset.day)}.<br/>If this count is from before then, <button class="btn link" data-mult>multiply by ${ratio}</button>`;
      }
    });
  };
  view.addEventListener('click', (e) => {
    const n = e.target.closest('.split-note');
    if (!n || !e.target.closest('button')) return;
    const tr = n.closest('tr');
    const input = $('.sh', tr);
    const ratio = Number(n.dataset.ratio);
    if (e.target.closest('[data-mult]')) { input.value = String(+(Number(input.value) * ratio).toPrecision(12)); input.dataset.multiplied = String(ratio); }
    else { input.value = String(+(Number(input.value) / Number(input.dataset.multiplied)).toPrecision(12)); input.dataset.multiplied = '1'; }
    revalue(tr);
    refreshSplits();
  });
  $('#odate', view)?.addEventListener('change', refreshSplits);
  refreshSplits();
  $('#use-first', view)?.addEventListener('click', () => { $('#odate', view).value = firstDate; refreshSplits(); });
  $('#do-import', view)?.addEventListener('click', async (e) => {
    const rows = $$('tr[data-p]', view)
      .filter((tr) => $('.inc', tr).checked)
      .map((tr) => {
        const p = s.proposals[+tr.dataset.p];
        return { tab: p.tab, account: $(`[data-acct="${tr.dataset.p}"]`, view).value.trim(), symbol: $('.sym', tr).value.trim(), shares: Number($('.sh', tr).value), cost: Number($('.cost', tr).value) };
      });
    if (!rows.length) { $('#imp-err', view).textContent = 'Select at least one row.'; return; }
    if (!confirm(`Record ${rows.length} starting position${rows.length === 1 ? '' : 's'}?`)) return;
    e.target.disabled = true;
    try {
      const r = await api('/setup/import', { method: 'POST', body: { rows, date: $('#odate', view).value } });
      toast(`Imported ${r.imported} positions`);
      state.me = await api('/me');
      if (!state.account && state.me.accounts[0]) setAccount(state.me.accounts[0]);
      renderShell();
      route();
    } catch (err) {
      e.target.disabled = false;
      $('#imp-err', view).textContent = err.message;
    }
  });

  // Spreadsheet & checks
  $('#sync', view)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('/setup/sync', { method: 'POST' }); toast('Spreadsheet updated'); route(); }
    catch (err) { e.target.disabled = false; toast(err.message); }
  });
  $$('[data-rebuild]', view).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Recalculate ${b.dataset.rebuild}'s cash and holdings from the transaction history?`)) return;
    await api('/setup/rebuild', { method: 'POST', body: { account: b.dataset.rebuild } });
    toast('Recalculated');
    route();
  }));
}

// ---------------------------------------------------------------- router
const ROUTES = { '': viewPortfolio, stock: viewStock, activity: viewActivity, family: viewFamily, transfers: viewTransfers, setup: viewSetup };
const ADMIN_ROUTES = new Set(['family', 'transfers', 'setup']);

async function route() {
  if (!state.me) return;
  const [, name = '', arg] = location.hash.replace(/^#\/?/, '#/').split('/');
  let key = Object.hasOwn(ROUTES, name) ? name : '';
  if (ADMIN_ROUTES.has(key) && !isAdmin()) key = '';
  const view = $('#view');
  if (!view) return;
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === (key || 'portfolio')));
  const token = ++state.renderToken;
  window.scrollTo(0, 0);

  if (!state.account && !['setup', 'family'].includes(key)) {
    view.innerHTML = isAdmin()
      ? `<div class="empty-state"><b>Welcome to CAP Brokerage</b>There are no accounts yet. Head to <a href="#/setup">Setup</a> to add the kids and import their holdings from the spreadsheet.</div>`
      : `<div class="empty-state"><b>No account yet</b>Your email isn't linked to an account yet. Ask a parent to set one up for you.</div>`;
    return;
  }
  view.innerHTML = '<div class="boot" style="min-height:50vh"><div class="spinner"></div></div>';
  try {
    await ROUTES[key](view, token, arg);
  } catch (e) {
    if (token !== state.renderToken || e.status === 401) return;
    view.innerHTML = `<div class="empty-state"><b>Something went wrong</b>${esc(e.message)}<br/><br/><button class="btn ghost small" onclick="location.reload()">Reload</button></div>`;
  }
}

async function boot() {
  try {
    state.config = state.config || (await api('/config'));
  } catch (e) {
    app.innerHTML = `<div class="login"><div class="login-card"><div class="card"><b>Can't load CAP Brokerage</b><p class="error">${esc(e.message)}</p></div></div></div>`;
    return;
  }
  try {
    state.me = await api('/me');
  } catch (e) {
    if (e.status === 401) return; // login page already shown
    return renderLogin(e.message);
  }
  const saved = store.get('cap.account');
  state.account = state.me.accounts.includes(saved) ? saved : state.me.accounts[0] || null;
  renderShell();
  if (!state.account && isAdmin() && !location.hash.includes('setup')) location.hash = '#/setup';
  route();
}

window.addEventListener('hashchange', route);
boot();
