'use strict';

// Admin console → Features tab: every feature by plan and by who can use it
// (owner vs team member). Data: server/featureMatrix.js. Rendered on the server;
// the filters run in the page script (adminPage.js).

const { escapeHtml } = require('./security');
const { FEATURES, CHANGES, AREAS, PLAN_ORDER, PLAN_INFO, plansOf } = require('./featureMatrix');
const { STAFF_PLANS } = require('./staffAccess');

const CHECK = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CROSS = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

const MARKS = {
  yes:  `<span class="fm yes" title="Yes">${CHECK}<span class="sr">Yes</span></span>`,
  no:   `<span class="fm no" title="No">${CROSS}<span class="sr">No</span></span>`,
  part: '<span class="fm part" title="Some of it (see note)">Limited</span>',
  auto: '<span class="fm auto" title="Bimbly does it by itself">Auto</span>',
  na:   '<span class="fm na" title="Doesn’t apply">–</span>',
};

const CSS = `
  .fmbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; margin-bottom: 12px; }
  .fmlegend { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; font-size: .875rem; color: var(--graphite-2); margin: 0 0 14px; }
  .fmlegend span.l { display: inline-flex; gap: 6px; align-items: center; }
  #fmTable { font-variant-numeric: normal; }
  #fmTable th, #fmTable td { text-align: center; vertical-align: middle; }
  #fmTable th:first-child, #fmTable td:first-child { text-align: left; white-space: normal; min-width: 260px; }
  #fmTable td:first-child { font-weight: 600; color: var(--graphite); }
  #fmTable td.fmc { width: 92px; }
  #fmTable td.fmc.who { background: rgba(35, 70, 200, 0.03); }
  #fmTable thead tr.grp th { text-align: center; border-bottom: 0; padding-bottom: 2px; }
  #fmTable thead tr.grp th.gwho { background: var(--ink-soft); color: var(--ink-deep); }
  #fmTable th { position: static; }
  #fmTable thead tr.cols th.who { background: var(--ink-soft); color: var(--ink-deep); }
  #fmTable th .pr { display: block; font-size: .75rem; font-weight: 600; text-transform: none; letter-spacing: 0; }
  #fmTable tr.area td { background: var(--tint); font-family: var(--f-display); font-weight: 800; font-size: .9375rem; color: var(--ink-deep); text-align: left; padding-top: 14px; }
  #fmTable td .cs { font-weight: 400; }
  #fmTable td .fflag { display: block; font-size: .8125rem; font-weight: 600; color: #8A5A00; margin-top: 4px; }
  #fmTable td .fflag::before { content: '⚠ '; }
  .fm { position: relative; display: inline-flex; align-items: center; justify-content: center; min-width: 28px; height: 26px; border-radius: 99px; font-size: .75rem; font-weight: 700; }
  .fm.yes { color: #1F7A45; background: #EAF6EF; width: 28px; }
  .fm.no { color: #B4261A; background: #FDECEA; width: 28px; }
  .fm.part { color: #6B4B00; background: #FFF6E0; border: 1px solid #EBCB7A; padding: 0 8px; }
  .fm.auto { color: var(--ink-deep); background: var(--ink-soft); border: 1px solid #B9C7F5; padding: 0 8px; }
  .fm.na { color: var(--graphite-2); }
  .fm.txt { color: var(--graphite); font-weight: 700; font-size: .8125rem; white-space: nowrap; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .fmside { display: grid; gap: 12px; grid-template-columns: 1fr; margin-top: 18px; }
  @media (min-width: 900px) { .fmside { grid-template-columns: 1fr 1fr; } }
  .fmside h3 { font-size: 1.0625rem; margin: 0 0 10px; }
  .chg { list-style: none; margin: 0; padding: 0; }
  .chg li { display: grid; grid-template-columns: 92px 52px 1fr; gap: 10px; padding: 8px 0; border-top: 1px solid var(--rule); font-size: .9375rem; align-items: baseline; }
  .chg li:first-child { border-top: 0; padding-top: 0; }
  .chg .d { color: var(--graphite-2); font-size: .8125rem; font-variant-numeric: tabular-nums; }
  .chg code { font-size: .75rem; color: var(--graphite-2); margin-left: 6px; }
  .pill.new { background: #EAF6EF; border-color: #A9D8BB; color: #1F5E37; }
  .pill.fix { background: #FFF6E0; border-color: #EBCB7A; color: #6B4B00; }
  .pill.change { background: var(--ink-soft); border-color: #B9C7F5; color: var(--ink-deep); }
  .todo { margin: 0; padding-left: 18px; font-size: .9375rem; line-height: 1.6; }
  #fmEmpty { padding: 18px; }
  @media (max-width: 760px) {
    #fmTable th:first-child, #fmTable td:first-child { min-width: 0; padding-left: 10px; }
    #fmTable td:first-child { font-size: .875rem; }
    #fmTable td.fmc { width: auto; padding: 8px 2px; }
    #fmTable th { padding: 8px 2px; font-size: .625rem; letter-spacing: 0; white-space: normal; }
    #fmTable th .pr { display: none; }
    .fm.yes, .fm.no { width: 24px; min-width: 24px; height: 24px; }
    .fm.txt { white-space: normal; font-size: .6875rem; }
    .fm.part, .fm.auto { padding: 0 5px; font-size: .6875rem; }
    .chg li { grid-template-columns: 1fr auto; }
    .chg li .d { grid-column: 1 / -1; }
  }
`;

function cellFor(f, plan) {
  if (f.planText) return `<span class="fm txt">${escapeHtml(f.planText[plan])}</span>`;
  return plansOf(f).includes(plan) ? MARKS.yes : MARKS.no;
}

function featureRow(f) {
  const plans = plansOf(f);
  const byPlan = f.planText ? 'plan' : plans.length < PLAN_ORDER.length ? 'plan' : 'all';
  const search = [f.area, f.feature, f.note, f.flag].filter(Boolean).join(' ').toLowerCase();
  return `<tr data-team="${f.team}" data-owner="${f.owner}" data-plans="${byPlan}" data-q="${escapeHtml(search)}">
    <td>${escapeHtml(f.feature)}${f.note ? `<span class="cs">${escapeHtml(f.note)}</span>` : ''}${f.flag ? `<span class="fflag">${escapeHtml(f.flag)}</span>` : ''}</td>
    ${PLAN_ORDER.map(p => `<td class="fmc">${cellFor(f, p)}</td>`).join('')}
    <td class="fmc who">${MARKS[f.owner]}</td>
    <td class="fmc who">${MARKS[f.team]}</td>
  </tr>`;
}

function notBuilt() {
  try {
    // Same list the competitor monitor uses; items drop out once their code exists
    return require('../competitor-monitor/bimbly-context').build().missingFeatures || [];
  } catch { return []; }
}

function featuresTab() {
  const staffPlans = STAFF_PLANS.map(p => PLAN_INFO[p].name).join(' and ');
  const teamCan = FEATURES.filter(f => f.team === 'yes' || f.team === 'part').length;
  const missing = notBuilt();
  return `
  <section id="tab-features" role="tabpanel" hidden>
    <p class="muted" style="margin-bottom:14px">Everything a shop gets, on which plan, and who in the shop can use it. Kept up to date with every feature and fix.</p>
    <div class="grid" style="margin-bottom:16px">
      <div class="tile"><div class="k">Features</div><div class="v">${FEATURES.length}</div><div class="s">in ${AREAS.length} areas</div></div>
      <div class="tile"><div class="k">Plan-limited</div><div class="v">${FEATURES.filter(f => f.planText || plansOf(f).length < PLAN_ORDER.length).length}</div><div class="s">differ between plans</div></div>
      <div class="tile"><div class="k">Team members can</div><div class="v">${teamCan}</div><div class="s">sign-ins on ${escapeHtml(staffPlans)} only</div></div>
      <div class="tile"><div class="k">Last change</div><div class="v" style="font-size:1.25rem">${escapeHtml(CHANGES[0] ? CHANGES[0].date : '–')}</div><div class="s">${escapeHtml(CHANGES[0] ? CHANGES[0].text : '')}</div></div>
    </div>
    <div class="fmbar filters" role="search">
      <label>Search<input type="search" id="fmQ" placeholder="Feature"></label>
      <label>Show<select id="fmShow">
        <option value="">Every feature</option>
        <option value="team">Team members can do</option>
        <option value="ownerOnly">Owner only</option>
        <option value="plan">Differs by plan</option>
        <option value="auto">Automatic</option>
      </select></label>
      <span class="count" id="fmCount"></span>
    </div>
    <div class="fmlegend">
      <span class="l">${MARKS.yes} Yes</span><span class="l">${MARKS.no} No</span>
      <span class="l">${MARKS.part} Some of it</span><span class="l">${MARKS.auto} Bimbly does it by itself</span>
      <span>Team member column: sign-ins exist on ${escapeHtml(staffPlans)} only.</span>
    </div>
    <div class="scroll"><table id="fmTable">
      <thead>
        <tr class="grp"><th></th><th colspan="${PLAN_ORDER.length}">Plan</th><th colspan="2" class="gwho">Who can do it</th></tr>
        <tr class="cols"><th>Feature</th>${PLAN_ORDER.map(p => `<th>${escapeHtml(PLAN_INFO[p].name)}<span class="pr">C$${PLAN_INFO[p].price}/mo</span></th>`).join('')}<th class="who">Owner</th><th class="who">Team member</th></tr>
      </thead>
      ${AREAS.map(a => `<tbody data-area="${escapeHtml(a)}"><tr class="area"><td colspan="${PLAN_ORDER.length + 3}">${escapeHtml(a)}</td></tr>${FEATURES.filter(f => f.area === a).map(featureRow).join('')}</tbody>`).join('')}
    </table><p class="muted" id="fmEmpty" hidden>No features match.</p></div>
    <div class="fmside">
      <div class="card2"><h3>Recent changes</h3><ul class="chg">${CHANGES.map(c => `<li><span class="d">${escapeHtml(c.date)}</span><span><span class="pill ${escapeHtml(c.kind)}">${c.kind === 'fix' ? 'Fix' : c.kind === 'change' ? 'Change' : 'New'}</span></span><span>${escapeHtml(c.text)}${c.commit ? `<code>${escapeHtml(c.commit)}</code>` : ''}</span></li>`).join('')}</ul></div>
      <div class="card2"><h3>Not built yet</h3>${missing.length ? `<ul class="todo">${missing.map(m => `<li>${escapeHtml(m)}</li>`).join('')}</ul>` : '<p class="muted">Nothing on the list.</p>'}<p class="hint" style="margin-top:10px">Same list the competitor monitor uses. An item drops off by itself once its code ships.</p></div>
    </div>
  </section>`;
}

// Page script: search + Show filter
const SCRIPT = `
  (function () {
    const q = document.getElementById('fmQ'), show = document.getElementById('fmShow');
    if (!q) return;
    const keep = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
    show.value = keep.get('admin.fmShow') || '';
    const test = {
      '': () => true,
      team: r => r.dataset.team === 'yes' || r.dataset.team === 'part',
      ownerOnly: r => r.dataset.owner === 'yes' && r.dataset.team === 'no',
      plan: r => r.dataset.plans === 'plan',
      auto: r => r.dataset.owner === 'auto',
    };
    function apply() {
      const words = q.value.trim().toLowerCase();
      let n = 0;
      document.querySelectorAll('#fmTable tbody').forEach(tb => {
        let any = false;
        tb.querySelectorAll('tr[data-q]').forEach(r => {
          const ok = (test[show.value] || test[''])(r) && (!words || r.dataset.q.includes(words));
          r.hidden = !ok; if (ok) { any = true; n++; }
        });
        tb.hidden = !any;
      });
      document.getElementById('fmCount').textContent = n + (n === 1 ? ' feature' : ' features');
      document.getElementById('fmEmpty').hidden = n > 0;
    }
    q.addEventListener('input', apply);
    show.addEventListener('change', () => { keep.set('admin.fmShow', show.value); apply(); });
    apply();
  })();
`;

module.exports = { featuresTab, FEATURES_CSS: CSS, FEATURES_SCRIPT: SCRIPT };
