'use strict';

// The admin console page (HTML + inline JS). Data comes from GET /admin/api/report.
// Same look as the dashboard and sign-in pages (ledger paper, pole-blue ink).

const { authHead } = require('./authPageStyles');
const { escapeHtml } = require('./security');
const { featuresTab, FEATURES_CSS, FEATURES_SCRIPT } = require('./adminFeatures');

const CSS = `
  body { background: var(--paper); }
  .wrap { max-width: 1320px; margin: 0 auto; padding: 20px 16px 64px; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
  .top .auth-logo { margin: 0; }
  .top .who { font-size: .9375rem; color: var(--graphite-2); display: flex; gap: 14px; align-items: center; }
  .bar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 18px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 4px; background: var(--tint); border: 1px solid var(--rule); border-radius: 8px; padding: 4px; }
  .tabs button { all: unset; cursor: pointer; padding: 8px 14px; border-radius: 6px; font-weight: 700; font-size: .9375rem; color: var(--graphite-2); }
  .tabs button[aria-selected=true] { background: var(--sheet); color: var(--ink-deep); box-shadow: 0 1px 2px rgba(0,0,0,.08); }
  .tabs button:focus-visible { outline: 3px solid var(--ink); }
  /* Form controls: same as the dashboard's .input / .select */
  select, input[type=number], input[type=search] {
    height: 42px; padding: 0 12px; font: inherit; font-size: 15px; color: var(--graphite);
    background-color: #fff; border: 1.5px solid var(--rule-strong); border-radius: 6px;
    transition: border-color 120ms, box-shadow 120ms; min-width: 0;
  }
  select {
    appearance: none; -webkit-appearance: none; padding-right: 36px; cursor: pointer; font-weight: 400;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1.5l5 5 5-5' fill='none' stroke='%23575963' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat; background-position: right 12px center;
  }
  input[type=search] {
    padding-left: 36px; -webkit-appearance: none; appearance: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%239A9CA6' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='m20 20-3.5-3.5'/%3E%3C/svg%3E");
    background-repeat: no-repeat; background-position: 12px center;
  }
  input::placeholder { color: #9A9CA6; }
  select:hover, input[type=number]:hover, input[type=search]:hover { border-color: #8EA6C2; }
  select:focus, input[type=number]:focus, input[type=search]:focus { outline: none; border-color: var(--ink); box-shadow: 0 0 0 3px rgba(35, 70, 200, 0.16); }
  input[type=number] { width: 100%; }
  input[type=checkbox] { width: 18px; height: 18px; margin: 0; accent-color: var(--ink); cursor: pointer; flex: none; }
  .period { display: inline-flex; align-items: center; gap: 10px; margin: 0; font-weight: 700; font-size: .9375rem; color: var(--graphite-2); }
  .period select { min-width: 170px; }
  .check { display: inline-flex !important; flex-direction: row !important; align-items: center; gap: 8px; margin: 0; font-weight: 400 !important; font-size: .9375rem !important; color: var(--graphite) !important; cursor: pointer; height: 42px; }
  .scroll-hint { display: none; font-size: .8125rem; color: var(--graphite-2); margin: 0 0 6px; }
  @media (max-width: 760px) { .scroll-hint { display: block; } }
  h2 { font-size: 1.25rem; margin: 28px 0 12px; }
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
  @media (max-width: 600px) {
    .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .tile { padding: 12px; }
    .tile .v { font-size: 1.375rem; }
    .tile .k { font-size: .75rem; }
    .tile .s { font-size: .8125rem; }
  }
  .tile { background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; padding: 14px 16px; }
  .tile .k { font-size: .8125rem; font-weight: 700; color: var(--graphite-2); text-transform: uppercase; letter-spacing: .04em; }
  .tile .v { font-family: var(--f-display); font-weight: 800; font-size: 1.75rem; letter-spacing: -.02em; line-height: 1.15; margin-top: 6px; overflow-wrap: anywhere; }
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
  .form label { font-size: .875rem; margin-bottom: 6px; }
  .form .hint { margin-top: 6px; }
  .fxgrid { display: grid; gap: 12px; grid-template-columns: 2fr 1fr 110px 1fr 1fr; }
  .fxgrid .fxnote { grid-column: 1 / -1; }
  .fxgrid label { display: flex; flex-direction: column; gap: 6px; margin: 0; font-size: .875rem; font-weight: 700; color: var(--graphite); }
  .fxgrid .opt { font-weight: 400; color: var(--graphite-2); }
  .fxgrid input[type=text], .fxgrid input[type=date] { height: 42px; min-height: 0; padding: 0 12px; font: inherit; font-size: 15px; color: var(--graphite); background: #fff; border: 1.5px solid var(--rule-strong); border-radius: 6px; width: 100%; }
  .fxgrid input:hover { border-color: #8EA6C2; }
  .fxgrid input:focus { outline: none; border-color: var(--ink); box-shadow: 0 0 0 3px rgba(35, 70, 200, 0.16); }
  .fxgrid [aria-invalid=true] { border-color: var(--stamp-btn); }
  #fxForm button.rbtn { width: auto; min-height: 0; height: 42px; font-size: 15px; border-radius: 6px; }
  #fxForm button.rbtn.ghost { border: 1.5px solid var(--rule-strong); }
  #fxTable td.fxact .linkbtn + .fxdel, #fxTable td.fxact .fxdel .linkbtn + .linkbtn { margin-left: 14px; }
  .rbtn.ghost { background: var(--sheet); color: var(--graphite); border: 1.5px solid var(--rule-strong); }
  .rbtn.ghost:hover:not(:disabled) { background: var(--ink-soft); border-color: var(--ink); color: var(--ink-deep); }
  #fxTable td:first-child, #fxTable th:first-child { text-align: left; }
  #fxTable td.fxact { text-align: right; white-space: nowrap; }
  @media (max-width: 760px) { .fxgrid { grid-template-columns: 1fr 1fr; } .fxgrid label:first-child { grid-column: 1 / -1; } #fxTable td.fxact { text-align: left; padding-top: 10px; } }
  .tile .v small { font-size: .55em; font-weight: 700; letter-spacing: 0; color: var(--graphite-2); }
  .filters input[type=search] { min-width: 260px; }
  @media (max-width: 600px) { .form { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 10px; } .form label { font-size: .8125rem; } .filters input[type=search] { min-width: 0; } }
  .hint { font-size: .8125rem; color: var(--graphite-2); margin-top: 4px; }
  details summary { cursor: pointer; color: var(--ink-deep); font-size: .8125rem; font-weight: 700; }
  .breakdown { text-align: left; font-size: .8125rem; color: var(--graphite-2); margin-top: 6px; line-height: 1.6; }
  .muted { color: var(--graphite-2); font-size: .9375rem; }
  [hidden] { display: none !important; }

  /* Phones: tables become stacked cards (label left, value right) */
  @media (max-width: 760px) {
    .filters input[type=search] { width: 100%; }
    .scroll:has(table.cards) { border: 0; background: none; overflow: visible; }
    table.cards, table.cards tbody { display: block; }
    table.cards thead { display: none; }
    table.cards tr { display: block; background: var(--sheet); border: 1px solid var(--rule); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; }
    table.cards td { display: block; padding: 6px 0; border: 0; white-space: normal; text-align: right; }
    table.cards td + td { border-top: 1px solid var(--rule); }
    table.cards td::before { content: attr(data-label); float: left; margin-right: 12px; font-size: .875rem; font-weight: 700; color: var(--graphite-2); }
    table.cards td:not([data-label]) { text-align: left; }
    table.cards td:not([data-label])::before { content: none; }
    table.cards td:first-child { padding-top: 0; }
    table.cards td .stack { clear: both; }
    table.cards details { display: inline-block; text-align: right; }
    #calls td + td { border-top: 0; }
    table.cards tr.dim td { background: none; }
    tr.dim { opacity: .85; }
    #calls tr { display: grid; grid-template-columns: 1fr auto; column-gap: 12px; }
    #calls td.c-when { font-weight: 700; color: var(--graphite); }
    #calls td.c-shopname { grid-column: 1; color: var(--graphite-2); padding-top: 0; }
    #calls td.c-out { grid-column: 2; grid-row: 1 / span 2; align-self: start; padding-top: 0; }
    #calls td[data-label] { grid-column: 1 / -1; }
    #calls td.sum { grid-column: 1 / -1; min-width: 0; max-width: none; padding-top: 8px; }
    #calls tbody tr[aria-selected=true] { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); background: var(--ink-soft); }
    #calls tbody tr:hover { border-color: #8EA6C2; }
    #calls tbody tr td, #calls tbody tr:hover td, #calls tbody tr[aria-selected=true] td { background: none; }
  }
  .filters { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; margin-bottom: 12px; }
  .filters label { display: flex; flex-direction: column; gap: 6px; margin: 0; font-size: .875rem; font-weight: 700; color: var(--graphite); }
  @media (max-width: 600px) { .filters label { flex: 1 1 140px; } .filters label:first-child { flex-basis: 100%; } .filters select, .filters input[type=search] { width: 100%; } }
  .filters input[type=search] { width: min(320px, 100%); }
  .filters .count { font-size: .875rem; color: var(--graphite-2); margin-left: auto; align-self: center; }
  .att { list-style: none; margin: 0; padding: 0; }
  .att li { display: flex; gap: 10px; align-items: baseline; padding: 10px 0; border-top: 1px solid var(--rule); }
  .att li:first-child { border-top: 0; padding-top: 0; }
  .att .who { font-weight: 700; min-width: 180px; }
  .flag { display: block; font-size: .8125rem; margin-top: 3px; white-space: normal; max-width: 340px; }
  .flag.urgent { color: #B4261A; } .flag.warn { color: #8A5A00; } .flag.info { color: var(--graphite-2); }
  .flag::before { content: '● '; }
  .pill.urgent2 { background: #FDECEA; border-color: #F2B8B0; color: #B4261A; }
  .pill.warn { background: #FFF6E0; border-color: #EBCB7A; color: #6B4B00; }
  .o-booked { background: #EAF6EF; border-color: #A9D8BB; color: #1F5E37; }
  .o-no_booking { } .o-hung_up, .o-silence { background: #FFF6E0; border-color: #EBCB7A; color: #6B4B00; }
  .o-error { background: #FDECEA; border-color: #F2B8B0; color: #B4261A; }
  #ctiles { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
  #calls th:nth-child(2), #calls td:nth-child(2) { text-align: left; }
  .tile.pick { cursor: pointer; } .tile.pick[aria-pressed=true] { border-color: var(--ink-deep); box-shadow: inset 0 0 0 1px var(--ink-deep); }
  #calls td.sum { white-space: normal; text-align: left; min-width: 260px; max-width: 520px; color: var(--graphite-2); font-size: .875rem; }
  #calls tbody tr { cursor: pointer; }
  @media (min-width: 761px) { #calls tbody tr:hover td { background: var(--tint); } #calls tr[aria-selected=true] td { background: var(--ink-soft); } }
  .callview { margin-top: 12px; }
  .transcript { white-space: pre-wrap; font-size: .9375rem; line-height: 1.6; max-height: 60vh; overflow-y: auto; background: var(--tint); border: 1px solid var(--rule); border-radius: 6px; padding: 12px 14px; margin-top: 10px; }
  .rbar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 12px; }
  .rbtn { display: inline-flex; align-items: center; height: 42px; padding: 0 16px; font-family: var(--f-display); font-weight: 700; font-size: 15px; border-radius: 6px; border: 0; background: var(--ink); color: #fff; cursor: pointer; transition: background-color 120ms; }
  .rbtn:hover:not(:disabled) { background: var(--ink-deep); }
  .rbtn:disabled { opacity: .55; cursor: default; }
  .rbtn:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
  .genbox { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-start; justify-content: flex-end; text-align: right; }
  .genbox > div { max-width: 300px; }
  .genbox .hint.err { color: var(--stamp-btn); }
  .pill.pricing { background: #EFF6FF; border-color: #BFDBFE; color: #1D4ED8; }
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
  return `<!DOCTYPE html><html lang="en"><head>${authHead('Admin | Bimbly')}<style>${CSS}${FEATURES_CSS}</style></head><body>
<div class="wrap">
  <div class="top"><a class="auth-logo" href="/admin" aria-label="Admin console home"><img src="/dashboard/brand/bimblyai-logo-primary.svg" alt="Bimbly admin" width="166" height="40"></a><div class="who"><span>${escapeHtml(email)}</span><a href="/admin/logout">Sign out</a></div></div>
  <div class="bar">
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="overview">Overview</button>
      <button role="tab" aria-selected="false" data-tab="shops">Shops</button>
      <button role="tab" aria-selected="false" data-tab="calls">Calls</button>
      <button role="tab" aria-selected="false" data-tab="fixed">Fixed costs</button>
      <button role="tab" aria-selected="false" data-tab="calc">Pricing calculator</button>
      <button role="tab" aria-selected="false" data-tab="research">Market research</button>
      <button role="tab" aria-selected="false" data-tab="features">Features</button>
    </div>
    <label class="period" id="periodWrap">Period <select id="period">
      <option value="this_month">This month</option><option value="last_month">Last month</option>
      <option value="last_30">Last 30 days</option><option value="last_90">Last 90 days</option><option value="all">All time</option>
    </select></label>
  </div>
  <div id="mainStatus"><div id="msgs"></div>
  <p id="loading" class="muted">Loading…</p></div>

  <section id="tab-overview" role="tabpanel"></section>
  <section id="tab-shops" role="tabpanel" hidden>
    <div class="filters" role="search">
      <label>Search<input type="search" id="shopQ" placeholder="Shop name or email"></label>
      <label>Show<select id="shopShow">
        <option value="customers">Customers</option><option value="attention">Needs attention</option>
        <option value="trial">On trial</option><option value="paying">Paying</option>
        <option value="unfinished">Signup not finished</option><option value="test">Test shops</option>
        <option value="demo">Demo shops</option><option value="all">All shops</option>
      </select></label>
      <label>Plan<select id="shopPlan"><option value="">Any plan</option><option>Solo</option><option>Starter</option><option>Pro</option></select></label>
      <label>Sort by<select id="shopSort">
        <option value="">Revenue</option><option value="profit">Profit</option><option value="calls">Calls</option>
        <option value="bookings">Bookings</option><option value="fromBimbly">New customers from Bimbly</option>
        <option value="newest">Newest signup</option><option value="active">Last active</option><option value="name">Name</option>
      </select></label>
      <span class="count" id="shopCount"></span>
    </div>
    <div class="scroll"><table id="shops" class="cards"></table></div>
    <p class="hint">Costs: Vapi (exact per call) + Twilio call minutes + texts (Twilio's price) + phone number + Stripe fees. Revenue is what Stripe actually charged in the period. Cancelled bookings aren't counted.</p>
    <p class="hint"><strong>New customers from Bimbly</strong>: people who had never booked at this shop before and whose first booking came from Bimbly (the AI answering a call, or the online booking page), counted when that first booking was made in the chosen period. Bookings the shop added by hand and walk-ins don't count. The smaller "all time" number is the same count since the shop joined. It shows the new business Bimbly brought the shop, the number to quote when a shop asks if it's worth it.</p>
  </section>
  <section id="tab-calls" role="tabpanel" hidden>
    <div id="cmsgs"></div>
    <div class="grid" id="ctiles"></div>
    <div class="filters" style="margin-top:14px" role="search">
      <label>Search<input type="search" id="callQ" placeholder="Words said, or caller number"></label>
      <label>Shop<select id="callShop"><option value="">All shops</option></select></label>
      <label>Ended<select id="callOutcome"><option value="">Any way</option></select></label>
      <label class="check"><input type="checkbox" id="callCustomers"> Customers’ shops only</label>
      <span class="count" id="callCount"></span>
    </div>
    <p class="scroll-hint">Tap a call to read the transcript and play the recording.</p>
    <div class="scroll"><table id="calls" class="cards"></table></div>
    <div id="callView" class="callview"></div>
    <p class="hint">Hung up early = under 20 seconds. Went silent = Vapi ended the call after nobody spoke. No booking = a normal call that didn't book (often a question about prices or hours). Transcripts go back to Nov 27, 2026; Vapi deletes its own copy after 14 days, so older calls have none.</p>
  </section>
  <section id="tab-fixed" role="tabpanel" hidden>
    <p class="muted" style="margin-bottom:14px">What running Bimbly costs each month whatever the number of calls: hosting, database, email, your Vapi plan, domain. Per-call costs (Vapi minutes, Twilio, texts, numbers, Stripe fees) are already counted per shop, so don’t add them here.</p>
    <div class="grid" id="fxTiles"></div>
    <div id="fxMsgs" style="margin-top:12px"></div>
    <div class="card2" style="margin-top:12px">
      <form id="fxForm" novalidate>
        <h2 id="fxTitle" style="margin:0 0 12px;font-size:1.0625rem">Add a cost</h2>
        <div class="fxgrid">
          <label>Name<input type="text" id="fxName" list="fxNames" maxlength="80" placeholder="e.g. Render" autocomplete="off" required></label>
          <label>Per month<input type="number" id="fxAmount" min="0" max="100000" step="0.01" inputmode="decimal" placeholder="0.00" required></label>
          <label>Currency<select id="fxCurrency"><option>CAD</option><option>USD</option></select></label>
          <label>Paying since<input type="date" id="fxStart" required></label>
          <label><span>Stopped paying <span class="opt">(optional)</span></span><input type="date" id="fxEnd"></label>
          <label class="fxnote"><span>Note <span class="opt">(optional)</span></span><input type="text" id="fxNote" maxlength="200" placeholder="e.g. Starter plan, billed in USD" autocomplete="off"></label>
        </div>
        <datalist id="fxNames"><option>Render</option><option>Supabase</option><option>SendGrid</option><option>Vapi plan</option><option>Domain (GoDaddy)</option><option>Google Workspace</option><option>Twilio account</option><option>Anthropic API</option></datalist>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px">
          <button type="submit" class="rbtn" id="fxSave">Add cost</button>
          <button type="button" class="rbtn ghost" id="fxCancel" hidden>Cancel</button>
          <span class="hint" id="fxStatus" role="status" aria-live="polite" style="margin:0"></span>
        </div>
      </form>
    </div>
    <div class="scroll" style="margin-top:12px"><table id="fxTable" class="cards"></table></div>
    <p class="hint">USD costs are converted at <span id="fxRate">today’s rate</span>. Each cost counts only for the days you paid it, so “Last month” and “All time” stay right after you start or stop a service. Overview’s Costs and Profit include these.</p>
  </section>
  <section id="tab-calc" role="tabpanel" hidden></section>
  <section id="tab-research" role="tabpanel" hidden>
    <div class="rbar">
      <div class="tabs" role="group" aria-label="Which reports">
        <button data-rtype="" aria-selected="true">All</button>
        <button data-rtype="daily" aria-selected="false">Daily intel</button>
        <button data-rtype="research" aria-selected="false">Research reports</button>
        <button data-rtype="pricing" aria-selected="false">Pricing comparisons</button>
      </div>
      <div class="genbox">
        <div><button class="rbtn" data-gen="pricing">Generate pricing comparison</button><div class="hint" data-genstatus="pricing" aria-live="polite"></div></div>
        <div><button class="rbtn ghost" data-gen="research">Generate research report</button><div class="hint" data-genstatus="research" aria-live="polite"></div></div>
      </div>
    </div>
    <div id="rmsgs"></div>
    <div class="rgrid">
      <ul class="rlist" id="rlist" aria-label="Reports"><li class="muted" style="padding:14px">Loading…</li></ul>
      <div class="viewer" id="viewer"><p class="muted empty">Pick a report to read it here.</p></div>
    </div>
    <p class="hint" id="rfoot"></p>
  </section>
${featuresTab()}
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
    ['overview', 'shops', 'calls', 'fixed', 'calc', 'research', 'features'].forEach(x => { $('#tab-' + x).hidden = x !== t; });
    $('#periodWrap').hidden = t === 'research' || t === 'features';
    $('#mainStatus').hidden = t === 'research' || t === 'features';
    store.set('admin.tab', t);
    if (t === 'research' && !reports) loadReports();
    if (t === 'calls' && !callData) loadCalls();
    if (t === 'fixed' && !fxCosts) loadFixed();
  }
  let callData = null;
  let fxCosts = null, fxEditing = null;
  let reports = null;

  $('#period').value = store.get('admin.period') || 'this_month';
  $('#period').addEventListener('change', () => { store.set('admin.period', $('#period').value); load(); callData = null; if (!$('#tab-calls').hidden) loadCalls(); });
  const shopFilters = { shopQ: 'admin.shopQ', shopShow: 'admin.shopShow', shopPlan: 'admin.shopPlan', shopSort: 'admin.shopSort' };
  Object.entries(shopFilters).forEach(([id, key]) => {
    const el = $('#' + id);
    const saved = store.get(key);
    if (saved != null && (el.tagName !== 'SELECT' || [...el.options].some(o => o.value === saved))) el.value = saved;
    el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => { store.set(key, el.value); renderShops(); });
  });

  async function load() {
    $('#loading').hidden = false;
    $('#msgs').innerHTML = '';
    try {
      const res = await fetch('/admin/api/report?period=' + encodeURIComponent($('#period').value), { credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Couldn’t load the numbers.');
      report = data;
      renderMsgs(); renderOverview(); renderShops(); renderCalc(); renderFixed();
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
    const flagged = report.shops.filter(s => s.attention && s.attention.length);
    const rank = { urgent: 0, warn: 1, info: 2 };
    flagged.sort((a, b) => rank[a.attention[0].level] - rank[b.attention[0].level]);
    const attention = '<h2 style="margin-top:0">Needs attention</h2><div class="card2" style="margin-bottom:8px">' + (flagged.length
      ? '<ul class="att">' + flagged.map(s => '<li><span class="who">' + esc(s.name) + '</span><span>' +
          s.attention.map(a => '<span class="flag ' + a.level + '" style="max-width:none">' + esc(a.text) + '</span>').join('') + '</span></li>').join('') + '</ul>' +
        '<p class="hint" style="margin-top:10px"><button class="linkbtn" id="seeAttention">See these shops in the Shops tab</button></p>'
      : '<p class="muted" style="margin:0">Nothing needs a look right now: no failed payments, trials ending this week, missing numbers or drops in calls.</p>') +
      '</div><p class="hint">Dashboard activity is tracked from Nov 29, 2026, so “hasn’t opened the dashboard” warnings can only appear from mid-December.</p>';
    $('#tab-overview').innerHTML = attention +
      '<h2>' + esc(report.period.label) + '</h2>' +
      '<div class="grid">' +
        tile('Revenue', money(t.revenue), report.period.label + ' · charged by Stripe') +
        tile('Costs', money(t.costs), t.fixedCosts ? money(t.shopCosts) + ' per-shop costs + ' + money(t.fixedCosts) + ' fixed' : 'Vapi, Twilio, numbers, Stripe fees · <button class="linkbtn" data-goto="fixed">add fixed costs</button>') +
        tile('Profit', signed(t.profit), (t.revenue ? Math.round(t.profit / t.revenue * 100) + '% margin' : 'no revenue yet') + (t.fixedCosts ? ' · after fixed costs' : '')) +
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
    document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.goto)));
    const see = $('#seeAttention');
    if (see) see.addEventListener('click', () => { $('#shopShow').value = 'attention'; store.set('admin.shopShow', 'attention'); renderShops(); showTab('shops'); });
  }

  function pill(s) {
    const cls = /^Active/.test(s.status) ? 'ok' : /^Trial/.test(s.status) ? 'trial' : '';
    return '<span class="pill ' + cls + '">' + esc(s.status) + '</span>';
  }

  function renderShops() {
    if (!report) return;
    const q = $('#shopQ').value.trim().toLowerCase();
    const show = $('#shopShow').value, plan = $('#shopPlan').value, sort = $('#shopSort').value;
    const SHOW = {
      customers: s => !s.excluded,
      attention: s => s.attention && s.attention.length,
      trial: s => s.kind === 'customer' && /^Trial/.test(s.status),
      paying: s => s.mrr > 0,
      unfinished: s => s.kind === 'unfinished',
      test: s => s.kind === 'test',
      demo: s => s.kind === 'demo',
      all: () => true,
    };
    const SORT = {
      profit: (a, b) => b.profit - a.profit,
      calls: (a, b) => b.calls - a.calls,
      bookings: (a, b) => b.totalBookings - a.totalBookings,
      fromBimbly: (a, b) => b.newCustomersFromBimbly - a.newCustomersFromBimbly || b.allTimeCustomersFromBimbly - a.allTimeCustomersFromBimbly,
      newest: (a, b) => String(b.signedUp || '').localeCompare(String(a.signedUp || '')),
      active: (a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')),
      name: (a, b) => a.name.localeCompare(b.name),
    };
    const list = report.shops
      .filter(SHOW[show] || SHOW.customers)
      .filter(s => !plan || s.plan === plan)
      .filter(s => !q || (s.name + ' ' + (s.email || '')).toLowerCase().includes(q))
      .slice().sort(SORT[sort] || (() => 0));
    $('#shopCount').textContent = list.length + ' of ' + report.shops.length + ' shops';
    const head = '<thead><tr><th>Shop</th><th>Calls</th><th>Booked on call</th><th>Bookings</th><th title="People whose first booking at this shop came from Bimbly (AI call or online booking page)">New customers<br>from Bimbly</th><th>Clients</th><th>Revenue</th><th>Costs</th><th>Profit</th></tr></thead>';
    const shortDate = iso => new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
    const rows = list.map(s => {
      const b = s.bookings;
      const c = s.costs;
      const toggle = s.kind === 'demo' ? '' : '<button class="linkbtn" data-exclude="' + s.id + '" data-to="' + (!s.adminExclude) + '">' + (s.adminExclude ? 'Count in totals' : 'Leave out of totals') + '</button>';
      return '<tr class="' + (s.excluded ? 'dim' : '') + '">' +
        '<td><strong>' + esc(s.name) + '</strong> ' + pill(s) + '<span class="cs">' + esc(s.plan) + ' · C$' + s.planPrice + '/mo · ' + esc(s.email || '') + '</span>' +
          '<span class="cs">Signed up ' + (s.signedUp ? shortDate(s.signedUp) : '–') + ' · last active ' + (s.lastSeenAt ? shortDate(s.lastSeenAt) : 'not yet seen') + '</span>' +
          (s.attention || []).map(a => '<span class="flag ' + a.level + '">' + esc(a.text) + '</span>').join('') + toggle + '</td>' +
'<td data-label="Calls">' + s.calls + '<span class="cs">' + Math.round(s.minutes) + ' min' + (s.calls ? ' · avg ' + s.avgCallMinutes : '') + '</span></td>' +
'<td data-label="Booked on call">' + pct(s.callsThatBooked, s.calls) + '<span class="cs">' + s.callsThatBooked + ' of ' + s.calls + '</span></td>' +
'<td data-label="Bookings">' + s.totalBookings + stackBar(b) + '<span class="cs">AI ' + b.ai_call + ' · online ' + b.online + ' · shop ' + b.shop + ' · walk-in ' + b.walk_in + '</span></td>' +
'<td data-label="New from Bimbly">' + s.newCustomersFromBimbly + '<span class="cs">' + s.allTimeCustomersFromBimbly + ' since joining</span></td>' +
'<td data-label="Clients">' + s.totalClients + '</td>' +
'<td data-label="Revenue">' + money(s.revenue) + '<span class="cs">MRR ' + money(s.mrr, 0) + '</span></td>' +
'<td data-label="Costs"><details><summary>' + money(s.totalCost) + '</summary><div class="breakdown">Vapi ' + money(c.vapi) + '<br>Call minutes ' + money(c.callMinutes) + '<br>Texts (' + s.texts + ') ' + money(c.texts) + '<br>Phone number ' + money(c.phoneNumber) + '<br>Stripe fees ' + money(c.stripeFees) + (s.calls ? '<br><strong>Per call ' + money(s.costPerCall) + '</strong>' : '') + '</div></details></td>' +
'<td data-label="Profit">' + signed(s.profit) + '</td></tr>';
    }).join('');
    $('#shops').innerHTML = head + '<tbody>' + (rows || '<tr><td colspan="9" class="muted">No shops match. Try "All shops" or clear the search.</td></tr>') + '</tbody>';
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
    ['fixed', 'Your fixed costs (C$/month)', 'From the Fixed costs tab. Split across shops below.', 1],
    ['shopCount', 'Number of paying shops', 'Fixed costs are split across them.', 1],
  ];
  function calcDefaults() {
    const t = report.totals, r = report.rates;
    return { costPerMin: t.costPerMinute || 0.22, avgMin: 2.5, bookRate: 60, textCost: t.costPerText || +(r.smsFallbackUsd * r.usdToCad).toFixed(3), numberCost: +(r.numberMonthlyUsd * r.usdToCad).toFixed(2), fixed: t.fixedMonthly || 0, shopCount: Math.max(1, t.payingShops || 1),
      price_solo: report.plans.solo.price, price_starter: report.plans.starter.price, price_pro: report.plans.pro.price };
  }
  let calc = null;
  function renderCalc() {
    if (!calc) {
      try { calc = Object.assign(calcDefaults(), JSON.parse(store.get('admin.calc') || '{}')); } catch { calc = calcDefaults(); }
      calc.fixed = report.totals.fixedMonthly || 0; // always your real fixed costs; edit here to try other numbers
    }
    const field = (k, label, hint, step) => '<div><label for="cf-' + k + '">' + label + '</label><input type="number" min="0" step="' + step + '" id="cf-' + k + '" data-k="' + k + '" value="' + calc[k] + '">' + (hint ? '<div class="hint">' + hint + '</div>' : '') + '</div>';
    $('#tab-calc').innerHTML =
      '<div class="card2"><div class="form">' + CALC_FIELDS.map(f => field(...f)).join('') +
        field('price_solo', 'Solo price (C$/month)', '', 1) + field('price_starter', 'Starter price (C$/month)', '', 1) + field('price_pro', 'Pro price (C$/month)', '', 1) +
      '</div><p class="hint" style="margin-top:12px"><button class="linkbtn" id="calcReset">Reset to my real numbers</button></p></div>' +
      '<div id="calcOut"></div>';
    document.querySelectorAll('#tab-calc input').forEach(i => i.addEventListener('input', () => { calc[i.dataset.k] = parseFloat(i.value) || 0; const { fixed, ...keep } = calc; store.set('admin.calc', JSON.stringify(keep)); calcOut(); }));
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
        return tile(name + ' · C$' + p, be > 0 ? be.toFixed(1) + ' <small>calls/day</small>' : 'loses money', 'break-even, after Stripe fees, number' + (c.fixed ? ' and fixed costs' : ''));
      }).join('') + '</div>' +
      '<h2>Profit per shop per month</h2><p class="scroll-hint">Swipe the table sideways to see every plan.</p><div class="scroll"><table><thead><tr><th>Calls</th>' + plans.map(([n, p]) => '<th>' + n + ' (C$' + p + ')</th>').join('') + '</tr></thead><tbody>' + perDay.map(row).join('') + '</tbody></table></div>';
  }

  // ── Fixed costs ───────────────────────────────────────────────────────
  const fxToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const fxFirstOfMonth = () => fxToday().slice(0, 8) + '01';
  const fxDate = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const fxCad = c => c.currency === 'USD' ? c.amount * report.rates.usdToCad : c.amount;

  async function fxApi(method, url, body) {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 401) { location.href = '/admin/login'; throw new Error('Please sign in again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.field = data.field; throw e; }
    return data;
  }

  async function loadFixed() {
    try { fxCosts = (await fxApi('GET', '/admin/api/fixed-costs')).costs; renderFixed(); }
    catch (err) { $('#fxMsgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>'; }
  }

  function renderFixed() {
    if (!fxCosts || !report) return;
    const t = report.totals;
    const running = fxCosts.filter(c => !c.endedOn || c.endedOn >= fxToday());
    $('#fxTiles').innerHTML =
      tile('Per month now', money(t.fixedMonthly), running.length + ' running cost' + (running.length === 1 ? '' : 's')) +
      tile(esc(report.period.label), money(t.fixedCosts), 'counted in Overview’s profit') +
      '';
    $('#fxRate').textContent = 'US$1 = C$' + report.rates.usdToCad;
    $('#fxTiles').innerHTML +=
      tile('Per paying shop', t.payingShops ? money(t.fixedMonthly / t.payingShops) : '–', t.payingShops ? 'a month, across ' + t.payingShops + ' paying shop' + (t.payingShops === 1 ? '' : 's') : 'no paying shops yet');
    $('#fxTable').innerHTML = '<thead><tr><th>Cost</th><th>Per month</th><th>Paying since</th><th>Stopped</th><th></th></tr></thead><tbody>' +
      (fxCosts.map(c => {
        const ended = c.endedOn && c.endedOn < fxToday();
        return '<tr class="' + (ended ? 'dim' : '') + '"><td><strong>' + esc(c.name) + '</strong>' + (ended ? ' <span class="pill">Stopped</span>' : '') + (c.note ? '<span class="cs">' + esc(c.note) + '</span>' : '') + '</td>' +
          '<td data-label="Per month">' + (c.currency === 'USD' ? 'US$' + c.amount.toFixed(2) + '<span class="cs">' + money(fxCad(c)) + '</span>' : money(c.amount)) + '</td>' +
          '<td data-label="Paying since">' + esc(fxDate(c.startedOn)) + '</td>' +
          '<td data-label="Stopped">' + (c.endedOn ? esc(fxDate(c.endedOn)) : '–') + '</td>' +
          '<td class="fxact"><button class="linkbtn" data-fxedit="' + esc(c.id) + '">Edit</button> <span class="fxdel" data-id="' + esc(c.id) + '"><button class="linkbtn" data-fxdel="' + esc(c.id) + '">Remove</button></span></td></tr>';
      }).join('') || '<tr><td colspan="5" class="muted">No fixed costs yet. Add Render, Supabase, SendGrid and your Vapi plan above to see real profit.</td></tr>') + '</tbody>';
    document.querySelectorAll('[data-fxedit]').forEach(b => b.addEventListener('click', () => fxEdit(b.dataset.fxedit)));
    document.querySelectorAll('[data-fxdel]').forEach(b => b.addEventListener('click', () => {
      const wrap = b.parentElement;
      wrap.innerHTML = 'Remove? <button class="linkbtn" data-yes>Yes, remove</button> <button class="linkbtn" data-no>Keep</button>';
      wrap.querySelector('[data-no]').addEventListener('click', renderFixed);
      wrap.querySelector('[data-yes]').addEventListener('click', () => fxRemove(wrap.dataset.id));
      wrap.querySelector('[data-no]').focus();
    }));
  }

  function fxReset() {
    fxEditing = null;
    $('#fxForm').reset();
    $('#fxStart').value = fxFirstOfMonth();
    $('#fxTitle').textContent = 'Add a cost';
    $('#fxSave').textContent = 'Add cost';
    $('#fxCancel').hidden = true;
    document.querySelectorAll('#fxForm [aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  }
  function fxEdit(id) {
    const c = fxCosts.find(x => x.id === id);
    if (!c) return;
    fxEditing = id;
    $('#fxName').value = c.name; $('#fxAmount').value = c.amount; $('#fxCurrency').value = c.currency;
    $('#fxStart').value = c.startedOn; $('#fxEnd').value = c.endedOn || ''; $('#fxNote').value = c.note || '';
    $('#fxTitle').textContent = 'Edit ' + c.name;
    $('#fxSave').textContent = 'Save changes';
    $('#fxCancel').hidden = false;
    $('#fxStatus').textContent = '';
    $('#fxForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('#fxName').focus();
  }
  $('#fxCancel').addEventListener('click', () => { fxReset(); $('#fxStatus').textContent = ''; });

  async function afterFixedChange(msg) {
    $('#fxStatus').textContent = msg;
    calc = null; // calculator picks up the new monthly total
    await Promise.all([loadFixed(), load()]);
    renderFixed();
  }

  $('#fxForm').addEventListener('submit', async e => {
    e.preventDefault();
    document.querySelectorAll('#fxForm [aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
    const body = { name: $('#fxName').value, amount: $('#fxAmount').value, currency: $('#fxCurrency').value, startedOn: $('#fxStart').value, endedOn: $('#fxEnd').value || null, note: $('#fxNote').value };
    $('#fxSave').disabled = true;
    $('#fxStatus').textContent = 'Saving…';
    try {
      if (fxEditing) await fxApi('PUT', '/admin/api/fixed-costs/' + encodeURIComponent(fxEditing), body);
      else await fxApi('POST', '/admin/api/fixed-costs', body);
      const done = (fxEditing ? 'Saved ' : 'Added ') + body.name.trim() + '.';
      fxReset();
      await afterFixedChange(done);
    } catch (err) {
      $('#fxStatus').textContent = err.message;
      const map = { name: '#fxName', amount: '#fxAmount', currency: '#fxCurrency', startedOn: '#fxStart', endedOn: '#fxEnd' };
      if (err.field && map[err.field]) { $(map[err.field]).setAttribute('aria-invalid', 'true'); $(map[err.field]).focus(); }
    } finally { $('#fxSave').disabled = false; }
  });

  async function fxRemove(id) {
    const c = fxCosts.find(x => x.id === id);
    try {
      await fxApi('DELETE', '/admin/api/fixed-costs/' + encodeURIComponent(id));
      if (fxEditing === id) fxReset();
      await afterFixedChange('Removed ' + (c ? c.name : 'the cost') + '.');
    } catch (err) { $('#fxStatus').textContent = err.message; }
  }
  fxReset();

  // ── Calls ─────────────────────────────────────────────────────────────
  let callPick = '';
  const dur = sec => Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  const when = iso => new Date(iso).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  ['callQ', 'callShop', 'callOutcome', 'callCustomers'].forEach(id => $('#' + id).addEventListener(id === 'callQ' ? 'input' : 'change', () => { if (id === 'callOutcome') callPick = $('#callOutcome').value; renderCalls(); }));

  async function loadCalls() {
    $('#cmsgs').innerHTML = '<p class="muted">Loading calls…</p>';
    try {
      const res = await fetch('/admin/api/calls?period=' + encodeURIComponent($('#period').value), { credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Couldn’t load the calls.');
      callData = data;
      $('#cmsgs').innerHTML = (data.warnings || []).map(w => '<div class="notice warn">' + esc(w) + '</div>').join('') +
        (data.truncated ? '<div class="notice">Showing the newest 2,000 calls. Pick a shorter period to see the rest.</div>' : '');
      const shops = [...new Map(data.calls.map(c => [c.shop.id || '', c.shop.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
      const keep = $('#callShop').value;
      $('#callShop').innerHTML = '<option value="">All shops</option>' + shops.map(([id, n]) => '<option value="' + esc(id) + '">' + esc(n) + '</option>').join('');
      if (shops.some(([id]) => id === keep)) $('#callShop').value = keep;
      $('#callOutcome').innerHTML = '<option value="">Any way</option>' + Object.entries(data.outcomes).map(([k, v]) => '<option value="' + k + '">' + esc(v) + '</option>').join('');
      $('#callOutcome').value = callPick;
      renderCalls();
    } catch (err) {
      $('#cmsgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
    }
  }

  function filteredCalls() {
    const q = $('#callQ').value.trim().toLowerCase(), shop = $('#callShop').value, outcome = $('#callOutcome').value, cust = $('#callCustomers').checked;
    return callData.calls.filter(c => (!shop || (c.shop.id || '') === shop) && (!cust || c.shop.kind === 'customer') &&
      (!outcome || c.outcome === outcome) && (!q || ((c.summary || '') + ' ' + (c.opening || '') + ' ' + (c.caller || '')).toLowerCase().includes(q)));
  }

  function renderCalls() {
    if (!callData) return;
    const outcome = $('#callOutcome').value;
    // Tiles count everything but the outcome filter, and pick it when clicked
    const saved = $('#callOutcome').value; $('#callOutcome').value = '';
    const base = filteredCalls(); $('#callOutcome').value = saved;
    const total = base.length;
    const tileFor = (k, label) => {
      const n = k ? base.filter(c => c.outcome === k).length : total;
      return '<div class="tile pick" role="button" tabindex="0" data-pick="' + k + '" aria-pressed="' + (outcome === k) + '"><div class="k">' + label + '</div><div class="v">' + n + '</div><div class="s">' + (k && total ? Math.round(n / total * 100) + '% of calls' : 'in ' + esc(callData.period.label.toLowerCase())) + '</div></div>';
    };
    $('#ctiles').innerHTML = tileFor('', 'All calls') + Object.entries(callData.outcomes).map(([k, v]) => tileFor(k, v)).join('');
    document.querySelectorAll('[data-pick]').forEach(t => {
      const pick = () => { callPick = $('#callOutcome').value = t.dataset.pick; renderCalls(); };
      t.addEventListener('click', pick);
      t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    });
    const list = filteredCalls();
    $('#callCount').textContent = list.length + ' of ' + callData.calls.length + ' calls';
    $('#calls').innerHTML = '<thead><tr><th>When</th><th>Shop</th><th>Caller</th><th>Length</th><th>Ended</th><th style="text-align:left">What the call was about</th></tr></thead><tbody>' +
      (list.map(c => '<tr data-call="' + esc(c.id) + '" tabindex="0">' +
        '<td class="c-when">' + esc(when(c.startedAt)) + '</td><td class="c-shopname" style="text-align:left">' + esc(c.shop.name) + '</td><td data-label="Caller">' + esc(c.caller || '–') + '</td><td data-label="Length">' + dur(c.seconds) + '</td>' +
        '<td class="c-out"><span class="pill o-' + c.outcome + '">' + esc(callData.outcomes[c.outcome]) + '</span></td>' +
        '<td class="sum">' + (c.summary ? esc(c.summary) : c.opening ? 'Caller: “' + esc(c.opening) + '”' : 'The caller didn’t say anything') + '</td></tr>').join('') ||
       '<tr><td colspan="6" class="muted">No calls match.</td></tr>') + '</tbody>';
    document.querySelectorAll('[data-call]').forEach(r => {
      r.addEventListener('click', () => openCall(r.dataset.call));
      r.addEventListener('keydown', e => { if (e.key === 'Enter') openCall(r.dataset.call); });
    });
  }

  async function openCall(id) {
    document.querySelectorAll('[data-call]').forEach(r => r.setAttribute('aria-selected', String(r.dataset.call === id)));
    const box = $('#callView');
    box.innerHTML = '<div class="card2"><p class="muted">Loading call…</p></div>';
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    try {
      const res = await fetch('/admin/api/calls/' + encodeURIComponent(id), { credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const c = await res.json();
      if (!res.ok) throw new Error(c.error || 'Couldn’t load this call.');
      const b = c.booking;
      box.innerHTML = '<div class="card2">' +
        '<div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><strong>' + esc(c.shop.name) + ' · ' + esc(when(c.startedAt)) + ' · ' + dur(c.seconds) + '</strong>' +
        '<span class="pill o-' + c.outcome + '">' + esc(callData.outcomes[c.outcome]) + '</span></div>' +
        '<p class="muted" style="margin:6px 0 0">Caller ' + esc(c.caller || 'unknown') + ' · Vapi ended reason: ' + esc(c.endedReason || '–') + '</p>' +
        (b ? '<p style="margin:8px 0 0">Booked: <strong>' + esc(b.customer || '') + '</strong>, ' + esc(b.service || '') + ', ' + esc(b.date || '') + ' ' + esc((b.time || '').slice(0, 5)) + (b.status ? ' (' + esc(b.status) + ')' : '') + '</p>' : '') +
        (c.summary ? '<p style="margin:8px 0 0">' + esc(c.summary) + '</p>' : '') +
        (c.hasRecording ? '<audio id="callAudio" controls preload="none" style="width:100%;margin-top:10px" src="/admin/calls/' + encodeURIComponent(c.id) + '/recording"></audio>' +
          '<p class="hint" id="audioNote" style="margin:4px 0 0"><a href="/admin/calls/' + encodeURIComponent(c.id) + '/recording?download=1">Download recording (.wav)</a></p>' : '') +
        (c.transcript ? '<div class="transcript">' + esc(c.transcript) + '</div>' : '<p class="muted" style="margin-top:10px">No transcript for this call. Calls before Nov 27, 2026 weren’t saved, and Vapi only keeps 14 days.</p>') +
        '</div>';
      const audio = $('#callAudio');
      if (audio) audio.addEventListener('error', () => { $('#audioNote').textContent = 'This recording can’t be played. Vapi keeps recordings for 14 days, so older calls only have the transcript.'; });
    } catch (err) {
      box.innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
    }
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
          (r.type === 'research' ? ' <span class="pill research">Research</span>' : r.type === 'pricing' ? ' <span class="pill pricing">Pricing</span>' : ' <span class="pill">Daily · ' + r.changes + ' change' + (r.changes === 1 ? '' : 's') + '</span>') +
          (r.urgent ? ' <span class="pill urgent">Urgent</span>' : '') + '</span>' +
        '<span class="m">' + esc(r.urgent || r.summary) + '</span>' +
      '</button></li>').join('')
      : '<li class="muted" style="padding:14px">No reports yet.</li>';
    document.querySelectorAll('[data-rid]').forEach(b => b.addEventListener('click', () => openReport(b.dataset.rid)));
    const n = t => list.filter(r => r.type === t).length;
    $('#rfoot').textContent = list.length + ' saved report' + (list.length === 1 ? '' : 's') +
      (rtype ? '' : ' (' + n('daily') + ' daily, ' + n('research') + ' research, ' + n('pricing') + ' pricing)') +
      (data.quietDays && (!rtype || rtype === 'daily') ? '. ' + data.quietDays + ' daily runs found no changes and saved no report.' : '.');
    const jobs = data.jobs || {};
    setGenState('research', jobs.research);
    setGenState('pricing', jobs.pricing);
    clearTimeout(pollTimer);
    if ((jobs.research && jobs.research.startedAt) || (jobs.pricing && jobs.pricing.startedAt)) pollTimer = setTimeout(loadReports, 60000);
    if (!current && list.length) openReport(list[0].id);
  }

  let pollTimer = null;
  const TYPE_NAME = { research: 'Research report', pricing: 'Pricing comparison', daily: 'Daily intel' };

  function openReport(id) {
    const r = (reports || []).find(x => x.id === id);
    if (!r) return;
    current = id;
    document.querySelectorAll('[data-rid]').forEach(b => b.setAttribute('aria-current', String(b.dataset.rid === id)));
    const url = '/admin/reports/' + encodeURIComponent(id);
    $('#viewer').innerHTML = '<div class="vh"><strong>' + (TYPE_NAME[r.type] || 'Report') + ' · ' + esc(fmtDate(r.date)) + '</strong>' +
      '<a href="' + url + '" target="_blank" rel="noopener">Open in a new tab</a></div>' +
      '<iframe src="' + url + '" title="' + esc((TYPE_NAME[r.type] || 'Report') + ' ' + r.date) + '" sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe>';
  }

  const GEN = {
    research: { idle: 'Generate research report', busy: 'Research report in progress…', note: 'Takes about 25 minutes; it shows up here and in your email when done.' },
    pricing: { idle: 'Generate pricing comparison', busy: 'Pricing comparison in progress…', note: 'Takes about 10 minutes; it shows up here when done.' },
  };
  const hhmm = iso => new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  function setGenState(kind, state) {
    const btn = document.querySelector('[data-gen="' + kind + '"]');
    const out = document.querySelector('[data-genstatus="' + kind + '"]');
    const running = state && state.startedAt;
    btn.disabled = !!running;
    btn.textContent = running ? GEN[kind].busy : GEN[kind].idle;
    out.classList.toggle('err', !running && !!(state && state.lastError));
    out.textContent = running ? 'Started ' + hhmm(state.startedAt) + '. ' + GEN[kind].note
      : state && state.lastError ? 'The last one failed at ' + hhmm(state.lastError.at) + ': ' + state.lastError.message
      : '';
  }

  document.querySelectorAll('[data-gen]').forEach(btn => btn.addEventListener('click', async () => {
    const kind = btn.dataset.gen;
    btn.disabled = true;
    try {
      const res = await fetch('/admin/api/' + kind + '-report', { method: 'POST', credentials: 'same-origin' });
      if (res.status === 401) { location.href = '/admin/login'; return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 409) throw new Error(data.error || 'Couldn’t start the report.');
      setGenState(kind, { startedAt: data.startedAt });
      clearTimeout(pollTimer);
      pollTimer = setTimeout(loadReports, 60000);
    } catch (err) {
      btn.disabled = false;
      $('#rmsgs').innerHTML = '<div class="notice warn">' + esc(err.message) + '</div>';
    }
  }));

  showTab(store.get('admin.tab') || 'overview');
  load();
})();
${FEATURES_SCRIPT}
</script></body></html>`;
}

module.exports = { adminPage };
