'use strict';

// The admin console page (HTML + inline JS). Data comes from GET /admin/api/report.
// Same look as the dashboard and sign-in pages (ledger paper, pole-blue ink).

const { authHead, LOGO } = require('./authPageStyles');
const { escapeHtml } = require('./security');

const CSS = `
  body { background: var(--paper); }
  .wrap { max-width: 1320px; margin: 0 auto; padding: 20px 16px 64px; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
  .top .auth-logo { margin: 0; }
  .top .who { font-size: .9375rem; color: var(--graphite-2); display: flex; gap: 14px; align-items: center; }
  .bar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 18px; }
  .tabs { display: flex; gap: 4px; background: var(--tint); border: 1px solid var(--rule); border-radius: 8px; padding: 4px; }
  .tabs button { all: unset; cursor: pointer; padding: 8px 14px; border-radius: 6px; font-weight: 700; font-size: .9375rem; color: var(--graphite-2); }
  .tabs button[aria-selected=true] { background: var(--sheet); color: var(--ink-deep); box-shadow: 0 1px 2px rgba(0,0,0,.08); }
  .tabs button:focus-visible { outline: 3px solid var(--ink); }
  select, input[type=number] { font: inherit; font-size: .9375rem; padding: 8px 10px; border: 1px solid var(--rule-strong); border-radius: 6px; background: var(--sheet); color: var(--graphite); }
  input[type=number] { width: 100%; }
  h2 { font-size: 1.25rem; margin: 28px 0 12px; }
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
  .tile { background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; padding: 14px 16px; }
  .tile .k { font-size: .8125rem; font-weight: 700; color: var(--graphite-2); text-transform: uppercase; letter-spacing: .04em; }
  .tile .v { font-family: var(--f-display); font-weight: 800; font-size: 1.75rem; letter-spacing: -.02em; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .tile .s { font-size: .875rem; color: var(--graphite-2); margin-top: 2px; }
  .pos { color: #1F7A45; } .neg { color: #B4261A; }
  .card2 { background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; padding: 16px; }
  .notice { padding: 10px 14px; border-radius: 6px; font-size: .9375rem; margin: 0 0 12px; background: var(--ink-soft); border: 1px solid #B9C7F5; color: var(--ink-deep); }
  .notice.warn { background: #FFF6E0; border-color: #EBCB7A; color: #6B4B00; }
  .scroll { overflow-x: auto; border: 1px solid var(--rule); border-radius: 8px; background: var(--sheet); }
  table { border-collapse: collapse; width: 100%; font-size: .9375rem; font-variant-numeric: tabular-nums; }
  th, td { padding: 10px 9px; text-align: right; border-bottom: 1px solid var(--rule); white-space: nowrap; vertical-align: top; }
  th { font-size: .8125rem; text-transform: uppercase; letter-spacing: .04em; color: var(--graphite-2); background: var(--tint); position: sticky; top: 0; }
  th:first-child, td:first-child { text-align: left; }
  tr.dim td { color: var(--graphite-2); background: #FBFBFA; }
  td .cs { display: block; font-size: .8125rem; color: var(--graphite-2); margin: 2px 0 0; }
  .pill { display: inline-block; font-size: .75rem; font-weight: 700; padding: 2px 8px; border-radius: 99px; background: var(--tint); border: 1px solid var(--rule); color: var(--graphite-2); }
  .pill.ok { background: #EAF6EF; border-color: #A9D8BB; color: #1F5E37; }
  .pill.trial { background: var(--ink-soft); border-color: #B9C7F5; color: var(--ink-deep); }
  .linkbtn { all: unset; cursor: pointer; color: var(--ink-deep); font-size: .8125rem; font-weight: 700; text-decoration: underline; text-underline-offset: .18em; }
  .stack { display: flex; height: 10px; border-radius: 99px; overflow: hidden; background: var(--tint); min-width: 90px; margin-top: 4px; }
  .stack span { display: block; height: 100%; }
  .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: .875rem; color: var(--graphite-2); margin: 8px 0 0; }
  .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
  .c-ai { background: #2346C8; } .c-online { background: #2E9E6B; } .c-shop { background: #C98A12; } .c-walk { background: #8A8D99; }
  .chart { width: 100%; height: 180px; display: block; }
  .chart text { font-size: 11px; fill: var(--graphite-2); }
  .two { display: grid; gap: 12px; grid-template-columns: 1fr; }
  @media (min-width: 900px) { .two { grid-template-columns: 1fr 1fr; } }
  .form { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
  .form label { font-size: .875rem; margin-bottom: 4px; }
  .hint { font-size: .8125rem; color: var(--graphite-2); margin-top: 4px; }
  details summary { cursor: pointer; color: var(--ink-deep); font-size: .8125rem; font-weight: 700; }
  .breakdown { text-align: left; font-size: .8125rem; color: var(--graphite-2); margin-top: 6px; line-height: 1.6; }
  .muted { color: var(--graphite-2); font-size: .9375rem; }
  [hidden] { display: none !important; }
  .rbar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 12px; }
  .rbtn { font: inherit; font-weight: 700; font-size: .9375rem; padding: 9px 16px; border-radius: 6px; border: 1px solid var(--ink-deep); background: var(--ink-deep); color: #fff; cursor: pointer; }
  .rbtn:disabled { opacity: .55; cursor: default; }
  .rbtn:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
  .rgrid { display: grid; gap: 12px; grid-template-columns: 1fr; }
  @media (min-width: 960px) { .rgrid { grid-template-columns: 340px 1fr; } }
  .rlist { list-style: none; margin: 0; padding: 0; background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; max-height: 76vh; overflow-y: auto; }
  .rlist li + li { border-top: 1px solid var(--rule); }
  .rlist button { all: unset; box-sizing: border-box; display: block; width: 100%; padding: 12px 14px; cursor: pointer; }
  .rlist button:hover { background: var(--tint); }
  .rlist button[aria-current=true] { background: var(--ink-soft); box-shadow: inset 3px 0 0 var(--ink-deep); }
  .rlist button:focus-visible { outline: 3px solid var(--ink); outline-offset: -3px; }
  .rlist .d { font-weight: 700; color: var(--graphite); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .rlist .m { font-size: .8125rem; color: var(--graphite-2); margin-top: 3px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .pill.research { background: #EAF6EF; border-color: #A9D8BB; color: #1F5E37; }
  .pill.urgent { background: #FDECEA; border-color: #F2B8B0; color: #B4261A; }
  .viewer { background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; min-height: 60vh; }
  .viewer .vh { display: flex; justify-content: space-between; gap: 12px; align-items: center; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid var(--rule); background: var(--tint); font-size: .9375rem; }
  .viewer iframe { border: 0; width: 100%; flex: 1; min-height: 76vh; background: #fff; }
  .viewer .empty { padding: 32px; }
`;

function adminPage({ email }) {
  return `<!DOCTYPE html><html lang="en"><head>${authHead('Admin | Bimbly')}<style>${CSS}</style></head><body>
<div class="wrap">
  <div class="top">${LOGO}<div class="who"><span>${escapeHtml(email)}</span><a href="/admin/logout">Sign out</a></div></div>
  <div class="bar">
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="overview">Overview</button>
      <button role="tab" aria-selected="false" data-tab="shops">Shops</button>
      <button role="tab" aria-selected="false" data-tab="calc">Pricing calculator</button>
      <button role="tab" aria-selected="false" data-tab="research">Market research</button>
    </div>
    <label class="muted" id="periodWrap">Period <select id="period">
      <option value="this_month">This month</option><option value="last_month">Last month</option>
      <option value="last_30">Last 30 days</option><option value="last_90">Last 90 days</option><option value="all">All time</option>
    </select></label>
  </div>
  <div id="mainStatus"><div id="msgs"></div>
  <p id="loading" class="muted">Loading…</p></div>

  <section id="tab-overview" role="tabpanel"></section>
  <section id="tab-shops" role="tabpanel" hidden>
    <label class="muted" style="display:inline-flex;gap:8px;align-items:center;margin-bottom:10px"><input type="checkbox" id="showAll"> Show demo, test and unfinished shops</label>
    <div class="scroll"><table id="shops"></table></div>
    <p class="hint">Costs: Vapi (exact per call) + Twilio call minutes + texts (Twilio's price) + phone number + Stripe fees. Revenue is what Stripe actually charged in the period. "From Bimbly" = customers whose first booking at the shop was an AI call or online. Cancelled bookings aren't counted.</p>
  </section>
  <section id="tab-calc" role="tabpanel" hidden></section>
  <section id="tab-research" role="tabpanel" hidden>
    <div class="rbar">
      <div class="tabs" role="group" aria-label="Which reports">
        <button data-rtype="" aria-selected="true">All</button>
        <button data-rtype="daily" aria-selected="false">Daily intel</button>
        <button data-rtype="research" aria-selected="false">Research reports</button>
      </div>
      <div style="text-align:right">
        <button class="rbtn" id="genResearch">Generate research report</button>
        <div class="hint" id="genStatus" aria-live="polite"></div>
      </div>
    </div>
    <div id="rmsgs"></div>
    <div class="rgrid">
      <ul class="rlist" id="rlist" aria-label="Reports"><li class="muted" style="padding:14px">Loading…</li></ul>
      <div class="viewer" id="viewer"><p class="muted empty">Pick a report to read it here.</p></div>
    </div>
    <p class="hint" id="rfoot"></p>
  </section>
</div>
<script>
(function () {
  const $ = s => document.querySelector(s);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (n, d = 2) => (n < 0 ? '−' : '') + 'C$' + Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: d, maximumFractionDigits: d });
  const signed = n => '<span class="' + (n > 0 ? 'pos' : n < 0 ? 'neg' : '') + '">' + money(n) + '</span>';
  const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '–';
  const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  let report = null;

  // Tabs
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  function showTab(t) {
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    ['overview', 'shops', 'calc', 'research'].forEach(x => { $('#tab-' + x).hidden = x !== t; });
    $('#periodWrap').hidden = t === 'research';
    $('#mainStatus').hidden = t === 'research';
    store.set('admin.tab', t);
    if (t === 'research' && !reports) loadReports();
  }
  let reports = null;

  $('#period').value = store.get('admin.period') || 'this_month';
  $('#period').addEventListener('change', () => { store.set('admin.period', $('#period').value); load(); });
  $('#showAll').checked = store.get('admin.showAll') === '1';
  $('#showAll').addEventListener('change', () => { store.set('admin.showAll', $('#showAll').checked ? '1' : '0'); renderShops(); });

  async function load() {
    $('#loading').hidden = false;
    $('#msgs').innerHTML = '';
    try {
      const res = await fetch('/admin/api/report?period=' + encodeURIComponent($('#period').value), { credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Couldn’t load the numbers.');
      report = data;
      renderMsgs(); renderOverview(); renderShops(); renderCalc();
    } catch (err) {
      $('#msgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
    } finally { $('#loading').hidden = true; }
  }

  function renderMsgs() {
    const out = (report.warnings || []).map(w => '<div class="notice warn">' + esc(w) + '</div>');
    if (report.callLogSince) {
      const since = new Date(report.callLogSince);
      if (since > new Date(report.period.from)) out.push('<div class="notice">Call records start ' + since.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) + ' (Vapi only keeps recent history), so earlier calls in this period aren’t counted.</div>');
    }
    $('#msgs').innerHTML = out.join('');
  }

  function tile(k, v, s) { return '<div class="tile"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') + '</div>'; }

  function stackBar(b) {
    const total = b.ai_call + b.online + b.shop + b.walk_in;
    if (!total) return '<div class="stack"></div>';
    const seg = (n, c) => n ? '<span class="' + c + '" style="width:' + (n / total * 100) + '%" title="' + n + '"></span>' : '';
    return '<div class="stack">' + seg(b.ai_call, 'c-ai') + seg(b.online, 'c-online') + seg(b.shop, 'c-shop') + seg(b.walk_in, 'c-walk') + '</div>';
  }
  const LEGEND = '<div class="legend"><span><i class="c-ai"></i>AI call</span><span><i class="c-online"></i>Online</span><span><i class="c-shop"></i>Added by shop</span><span><i class="c-walk"></i>Walk-in</span></div>';

  // Simple SVG bar chart: series = [{ date, values: [{ v, cls }] }]
  function barChart(rows, title) {
    if (!rows.length) return '<div class="card2"><strong>' + title + '</strong><p class="muted">Nothing in this period.</p></div>';
    const W = 600, H = 170, pad = 22, bw = Math.min(28, Math.max(2, (W - pad) / rows.length - 2));
    const max = Math.max(1, ...rows.map(r => r.values.reduce((t, x) => t + x.v, 0)));
    let bars = '';
    rows.forEach((r, i) => {
      let y = H - 16;
      const x = pad + i * ((W - pad) / rows.length);
      r.values.forEach(s => { if (!s.v) return; const h = s.v / max * (H - 30); y -= h; bars += '<rect class="' + s.cls + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1.5"><title>' + r.date + ': ' + s.v + '</title></rect>'; });
    });
    const first = rows[0].date.slice(5), last = rows[rows.length - 1].date.slice(5);
    return '<div class="card2"><strong>' + title + '</strong><svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(title) + '">' +
      '<text x="0" y="12">' + max + '</text><text x="0" y="' + (H - 16) + '">0</text>' + bars +
      '<text x="' + pad + '" y="' + H + '">' + first + '</text><text x="' + (W - 30) + '" y="' + H + '">' + last + '</text></svg></div>';
  }
  // fill rect colours from the legend classes
  const style = document.createElement('style');
  style.textContent = 'rect.c-ai{fill:#2346C8}rect.c-online{fill:#2E9E6B}rect.c-shop{fill:#C98A12}rect.c-walk{fill:#8A8D99}rect.c-calls{fill:#2346C8}';
  document.head.appendChild(style);

  function renderOverview() {
    const t = report.totals;
    const b = t.bookings, bt = b.ai_call + b.online + b.shop + b.walk_in;
    const days = report.daily;
    $('#tab-overview').innerHTML =
      '<div class="grid">' +
        tile('Revenue', money(t.revenue), report.period.label + ' · charged by Stripe') +
        tile('Costs', money(t.costs), 'Vapi, Twilio, numbers, Stripe fees') +
        tile('Profit', signed(t.profit), t.revenue ? Math.round(t.profit / t.revenue * 100) + '% margin' : 'no revenue yet') +
        tile('MRR', money(t.mrr, 0), t.payingShops + ' paying · ' + t.trialShops + ' on trial') +
      '</div><div class="grid" style="margin-top:12px">' +
        tile('Calls answered', t.calls.toLocaleString(), Math.round(t.minutes) + ' min' + (t.calls ? ' · avg ' + (t.minutes / t.calls).toFixed(1) + ' min' : '')) +
        tile('Bookings', bt.toLocaleString(), pct(b.ai_call, bt) + ' AI call · ' + pct(b.online, bt) + ' online') +
        tile('New customers from Bimbly', t.newCustomersFromBimbly.toLocaleString(), 'first booking by AI call or online') +
        tile('Cost per call minute', t.costPerMinute != null ? money(t.costPerMinute, 3) : '–', 'Vapi + Twilio, all shops') +
      '</div>' +
      (t.excludedShops ? '<p class="hint" style="margin-top:10px">Not in these totals: ' + t.excludedShops + ' demo, test or unfinished shops, which cost ' + money(t.excludedCosts) + ' this period.</p>' : '') +
      '<h2>Bookings by channel</h2><div class="card2">' + stackBar(b) + LEGEND +
        '<p class="muted" style="margin-top:8px">AI call ' + b.ai_call + ' · Online ' + b.online + ' · Added by shop ' + b.shop + ' · Walk-in ' + b.walk_in + '</p></div>' +
      '<h2>Day by day</h2><div class="two">' +
        barChart(days.map(d => ({ date: d.date, values: [{ v: d.calls, cls: 'c-calls' }] })), 'Calls answered') +
        barChart(days.map(d => ({ date: d.date, values: [{ v: d.ai_call, cls: 'c-ai' }, { v: d.online, cls: 'c-online' }, { v: d.shop, cls: 'c-shop' }, { v: d.walk_in, cls: 'c-walk' }] })), 'Bookings') +
      '</div>';
  }

  function pill(s) {
    const cls = /^Active/.test(s.status) ? 'ok' : /^Trial/.test(s.status) ? 'trial' : '';
    return '<span class="pill ' + cls + '">' + esc(s.status) + '</span>';
  }

  function renderShops() {
    if (!report) return;
    const all = $('#showAll').checked;
    const list = report.shops.filter(s => all || !s.excluded);
    const head = '<thead><tr><th>Shop</th><th>Calls</th><th>Booked on call</th><th>Bookings</th><th>From Bimbly</th><th>Clients</th><th>Revenue</th><th>Costs</th><th>Profit</th></tr></thead>';
    const rows = list.map(s => {
      const b = s.bookings;
      const c = s.costs;
      const toggle = s.kind === 'demo' ? '' : '<button class="linkbtn" data-exclude="' + s.id + '" data-to="' + (!s.adminExclude) + '">' + (s.adminExclude ? 'Count in totals' : 'Leave out of totals') + '</button>';
      return '<tr class="' + (s.excluded ? 'dim' : '') + '">' +
        '<td><strong>' + esc(s.name) + '</strong> ' + pill(s) + '<span class="cs">' + esc(s.plan) + ' · C$' + s.planPrice + '/mo · ' + esc(s.email || '') + '</span>' + toggle + '</td>' +
        '<td>' + s.calls + '<span class="cs">' + Math.round(s.minutes) + ' min' + (s.calls ? ' · avg ' + s.avgCallMinutes : '') + '</span></td>' +
        '<td>' + pct(s.callsThatBooked, s.calls) + '<span class="cs">' + s.callsThatBooked + ' of ' + s.calls + '</span></td>' +
        '<td>' + s.totalBookings + stackBar(b) + '<span class="cs">AI ' + b.ai_call + ' · online ' + b.online + ' · shop ' + b.shop + ' · walk-in ' + b.walk_in + '</span></td>' +
        '<td>' + s.newCustomersFromBimbly + '<span class="cs">' + s.allTimeCustomersFromBimbly + ' all time</span></td>' +
        '<td>' + s.totalClients + '</td>' +
        '<td>' + money(s.revenue) + '<span class="cs">MRR ' + money(s.mrr, 0) + '</span></td>' +
        '<td><details><summary>' + money(s.totalCost) + '</summary><div class="breakdown">Vapi ' + money(c.vapi) + '<br>Call minutes ' + money(c.callMinutes) + '<br>Texts (' + s.texts + ') ' + money(c.texts) + '<br>Phone number ' + money(c.phoneNumber) + '<br>Stripe fees ' + money(c.stripeFees) + (s.calls ? '<br><strong>Per call ' + money(s.costPerCall) + '</strong>' : '') + '</div></details></td>' +
        '<td>' + signed(s.profit) + '</td></tr>';
    }).join('');
    $('#shops').innerHTML = head + '<tbody>' + (rows || '<tr><td colspan="9" class="muted">No shops to show.</td></tr>') + '</tbody>';
    document.querySelectorAll('[data-exclude]').forEach(btn => btn.addEventListener('click', async () => {
      btn.disabled = true;
      const res = await fetch('/admin/api/shops/' + btn.dataset.exclude + '/exclude', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ exclude: btn.dataset.to === 'true' }) });
      if (res.ok) load(); else { btn.disabled = false; alertMsg('Couldn’t change that shop. Try again.'); }
    }));
  }
  function alertMsg(m) { $('#msgs').innerHTML = '<div class="notice warn">' + esc(m) + '</div>'; }

  // ── Pricing calculator ────────────────────────────────────────────────
  const CALC_FIELDS = [
    ['costPerMin', 'AI cost per call minute (C$)', 'From your real calls: Vapi + Twilio.', 0.001],
    ['avgMin', 'Average call length (minutes)', 'Test calls run long; real callers are often 1.5 to 2.5.', 0.1],
    ['bookRate', 'Calls that end in a booking (%)', 'Each booking sends a confirmation and a reminder text.', 1],
    ['textCost', 'Cost per text (C$)', 'From your real texts (Twilio, incl. carrier fees). Long texts are billed as 2–3 parts.', 0.001],
    ['numberCost', 'Phone number per shop (C$/month)', '', 0.01],
    ['fixed', 'Your fixed costs (C$/month)', 'Render, Supabase, SendGrid, Vapi plan… split across shops below.', 1],
    ['shopCount', 'Number of paying shops', 'Fixed costs are split across them.', 1],
  ];
  function calcDefaults() {
    const t = report.totals, r = report.rates;
    return { costPerMin: t.costPerMinute || 0.22, avgMin: 2.5, bookRate: 60, textCost: t.costPerText || +(r.smsFallbackUsd * r.usdToCad).toFixed(3), numberCost: +(r.numberMonthlyUsd * r.usdToCad).toFixed(2), fixed: 0, shopCount: Math.max(1, t.payingShops || 1),
      price_solo: report.plans.solo.price, price_starter: report.plans.starter.price, price_pro: report.plans.pro.price };
  }
  let calc = null;
  function renderCalc() {
    if (!calc) { try { calc = Object.assign(calcDefaults(), JSON.parse(store.get('admin.calc') || '{}')); } catch { calc = calcDefaults(); } }
    const field = (k, label, hint, step) => '<div><label for="cf-' + k + '">' + label + '</label><input type="number" min="0" step="' + step + '" id="cf-' + k + '" data-k="' + k + '" value="' + calc[k] + '">' + (hint ? '<div class="hint">' + hint + '</div>' : '') + '</div>';
    $('#tab-calc').innerHTML =
      '<div class="card2"><div class="form">' + CALC_FIELDS.map(f => field(...f)).join('') +
        field('price_solo', 'Solo price (C$/month)', '', 1) + field('price_starter', 'Starter price (C$/month)', '', 1) + field('price_pro', 'Pro price (C$/month)', '', 1) +
      '</div><p class="hint" style="margin-top:12px"><button class="linkbtn" id="calcReset">Reset to my real numbers</button></p></div>' +
      '<div id="calcOut"></div>';
    document.querySelectorAll('#tab-calc input').forEach(i => i.addEventListener('input', () => { calc[i.dataset.k] = parseFloat(i.value) || 0; store.set('admin.calc', JSON.stringify(calc)); calcOut(); }));
    $('#calcReset').addEventListener('click', () => { calc = calcDefaults(); store.set('admin.calc', '{}'); renderCalc(); });
    calcOut();
  }
  function calcOut() {
    const c = calc;
    const perCall = c.costPerMin * c.avgMin + (c.bookRate / 100) * 2 * c.textCost;
    const plans = [['Solo', c.price_solo], ['Starter', c.price_starter], ['Pro', c.price_pro]];
    const net = p => p - (p * 0.029 + 0.30) - c.numberCost - (c.shopCount ? c.fixed / c.shopCount : 0);
    const perDay = [1, 2, 3, 5, 8, 10, 15, 20, 30];
    const row = n => '<tr><td>' + n + (n === 1 ? ' call' : ' calls') + '/day <span class="cs">' + n * 30 + ' a month · cost ' + money(n * 30 * perCall, 0) + '</span></td>' + plans.map(([, p]) => '<td>' + signed(net(p) - n * 30 * perCall) + '</td>').join('') + '</tr>';
    $('#calcOut').innerHTML =
      '<h2>Each call costs about ' + money(perCall) + '</h2>' +
      '<div class="grid">' + plans.map(([name, p]) => {
        const be = perCall ? net(p) / perCall / 30 : Infinity;
        return tile(name + ' · C$' + p, be > 0 ? be.toFixed(1) + ' calls/day' : 'loses money', 'break-even, after Stripe fees, number' + (c.fixed ? ' and fixed costs' : ''));
      }).join('') + '</div>' +
      '<h2>Profit per shop per month</h2><div class="scroll"><table><thead><tr><th>Calls</th>' + plans.map(([n, p]) => '<th>' + n + ' (C$' + p + ')</th>').join('') + '</tr></thead><tbody>' + perDay.map(row).join('') + '</tbody></table></div>';
  }

  // ── Market research ───────────────────────────────────────────────────
  let rtype = store.get('admin.rtype') || '';
  let current = null;
  const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  document.querySelectorAll('[data-rtype]').forEach(b => {
    b.setAttribute('aria-selected', String(b.dataset.rtype === rtype));
    b.addEventListener('click', () => {
      rtype = b.dataset.rtype; store.set('admin.rtype', rtype);
      document.querySelectorAll('[data-rtype]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
      loadReports();
    });
  });

  async function loadReports() {
    $('#rmsgs').innerHTML = '';
    try {
      const res = await fetch('/admin/api/reports' + (rtype ? '?type=' + rtype : ''), { credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Couldn’t load the reports.');
      reports = data.reports;
      renderReports(data);
    } catch (err) {
      $('#rmsgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
      $('#rlist').innerHTML = '';
    }
  }

  function renderReports(data) {
    const list = data.reports;
    $('#rlist').innerHTML = list.length ? list.map(r =>
      '<li><button data-rid="' + esc(r.id) + '" aria-current="' + (r.id === current) + '">' +
        '<span class="d">' + esc(fmtDate(r.date)) +
          (r.type === 'research' ? ' <span class="pill research">Research</span>' : ' <span class="pill">Daily · ' + r.changes + ' change' + (r.changes === 1 ? '' : 's') + '</span>') +
          (r.urgent ? ' <span class="pill urgent">Urgent</span>' : '') + '</span>' +
        '<span class="m">' + esc(r.urgent || r.summary) + '</span>' +
      '</button></li>').join('')
      : '<li class="muted" style="padding:14px">No reports yet.</li>';
    document.querySelectorAll('[data-rid]').forEach(b => b.addEventListener('click', () => openReport(b.dataset.rid)));
    const daily = list.filter(r => r.type === 'daily').length, research = list.length - daily;
    $('#rfoot').textContent = list.length + ' saved report' + (list.length === 1 ? '' : 's') +
      (rtype ? '' : ' (' + daily + ' daily, ' + research + ' research)') +
      (data.quietDays && rtype !== 'research' ? '. ' + data.quietDays + ' daily runs found no changes and saved no report.' : '.');
    setGenState(data.researchRunning);
    if (!current && list.length) openReport(list[0].id);
  }

  function openReport(id) {
    const r = (reports || []).find(x => x.id === id);
    if (!r) return;
    current = id;
    document.querySelectorAll('[data-rid]').forEach(b => b.setAttribute('aria-current', String(b.dataset.rid === id)));
    const url = '/admin/reports/' + encodeURIComponent(id);
    $('#viewer').innerHTML = '<div class="vh"><strong>' + (r.type === 'research' ? 'Research report' : 'Daily intel') + ' · ' + esc(fmtDate(r.date)) + '</strong>' +
      '<a href="' + url + '" target="_blank" rel="noopener">Open in a new tab</a></div>' +
      '<iframe src="' + url + '" title="' + esc((r.type === 'research' ? 'Research report ' : 'Daily intel ') + r.date) + '" sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe>';
  }

  function setGenState(running) {
    const btn = $('#genResearch');
    btn.disabled = !!running;
    btn.textContent = running ? 'Research report in progress…' : 'Generate research report';
    $('#genStatus').textContent = running
      ? 'Started ' + new Date(running.startedAt).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }) + '. Takes about 20 minutes; it shows up here and in your email when done.'
      : '';
  }

  $('#genResearch').addEventListener('click', async () => {
    $('#genResearch').disabled = true;
    try {
      const res = await fetch('/admin/api/research-report', { method: 'POST', credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) { setGenState({ startedAt: data.startedAt }); return; }
      if (!res.ok) throw new Error(data.error || 'Couldn’t start the report.');
      setGenState({ startedAt: data.startedAt });
    } catch (err) {
      $('#genResearch').disabled = false;
      $('#rmsgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
    }
  });

  showTab(store.get('admin.tab') || 'overview');
  load();
})();
</script></body></html>`;
}

module.exports = { adminPage };
