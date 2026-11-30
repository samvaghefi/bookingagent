'use strict';

/**
 * Pricing comparison report: Bimbly's three plans against every competitor's tiers,
 * and which pricing model fits Bimbly (fixed monthly, monthly + usage, per staff,
 * included minutes + overage, …). Started from the admin console (Market research →
 * Generate pricing report); saved to competitor_report_log as report_type 'pricing'.
 *
 *   1. Research: one Claude call per competitor (web search + fetch on its listed
 *      pages) → structured JSON: tiers, prices, usage fees, AI receptionist, features
 *   2. Analysis: one Claude call with all of that + Bimbly's plans + Bimbly's REAL
 *      unit costs (call_log) → positioning, pricing models, recommended prices
 *   3. Profit tables are computed here, never by the model: monthly profit per shop
 *      at N calls a day, for today's plans and for the recommended ones
 *
 * Needs ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_KEY).
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });

const Anthropic = require('@anthropic-ai/sdk');
const { createClient } = require('@supabase/supabase-js');
const competitors = require('./competitors');
const bimblyContext = require('./bimbly-context');
const { PLAN_ORDER, PLAN_INFO } = require('../dashboard/plans');

const MODEL = 'claude-opus-5-5';
const BETAS = ['server-side-fallback-2026-07-01']; // a declined request is re-run on a fallback model
const CONCURRENCY = 3;
const CALLS_PER_DAY = [1, 2, 3, 5, 8, 10, 15, 20, 30];

// Unit-cost defaults (CAD), used when call_log has too little data. Same basis as the
// admin console's pricing calculator (server/adminStats.js RATES, 2026-11-29 numbers).
const DEFAULTS = {
  usdToCad: Number(process.env.USD_TO_CAD) || 1.38,
  costPerMinute: 0.221,      // Vapi + Twilio, per call minute
  costPerText: 0.045,        // a confirmation or reminder text, incl. carrier fees
  numberMonthly: 1.59,       // the shop's phone number
  stripePct: 0.029, stripeFixed: 0.30,
  avgCallMinutes: 2.5,       // real callers; test calls run longer
  bookingRate: 0.6,          // calls that end in a booking (each sends 2 texts)
};

// ─── Schemas (structured outputs) ─────────────────────────────────────────────

const str = { type: 'string' };
const strs = { type: 'array', items: str };
const nullNum = { type: ['number', 'null'] };
const enumOf = values => ({ type: 'string', enum: values });
const obj = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const AVAIL = enumOf(['yes', 'no', 'add_on', 'unknown']);
const FEATURES = {
  ai_phone_answering: 'AI answers phone calls',
  online_booking: 'Online booking page',
  sms_reminders: 'Text reminders',
  deposits: 'Deposits / no-show fees',
  multi_staff: 'Separate calendar per staff member',
  walk_in_queue: 'Walk-in queue',
  client_history: 'Client history',
  payments_pos: 'Card payments / POS',
  marketplace: 'Consumer marketplace listing',
  marketing: 'Marketing tools (campaigns, reviews)',
};

const RESEARCH_SCHEMA = obj({
  name: str,
  summary: str,
  pricingModel: enumOf(['fixed_monthly', 'per_staff', 'fixed_plus_usage', 'tiered_included_usage', 'free_plus_fees', 'commission', 'custom_quote', 'other']),
  tiers: { type: 'array', items: obj({
    tier: str,
    price: nullNum,
    currency: enumOf(['CAD', 'USD', 'EUR', 'GBP', 'other']),
    per: enumOf(['month', 'month_per_staff', 'month_billed_annually', 'free', 'custom_quote', 'other']),
    staffIncluded: str,
    keyFeatures: strs,
    priceNote: str,
  }) },
  usageFees: { type: 'array', items: obj({ fee: str, amount: str }) },
  aiReceptionist: obj({ offered: enumOf(['yes', 'no', 'add_on', 'beta', 'unknown']), product: str, price: str, notes: str }),
  features: obj(Object.fromEntries(Object.keys(FEATURES).map(k => [k, AVAIL]))),
  sources: strs,
  confidence: enumOf(['high', 'medium', 'low']),
});

const ANALYSIS_SCHEMA = obj({
  executiveSummary: str,
  bimblyPositioning: { type: 'array', items: obj({
    plan: enumOf(PLAN_ORDER),
    closestCompetitorTiers: strs,
    verdict: enumOf(['underpriced', 'about_right', 'overpriced']),
    reasoning: str,
  }) },
  pricingModels: { type: 'array', items: obj({
    model: str,
    howItWorks: str,
    competitorsUsingIt: strs,
    prosForBimbly: strs,
    consForBimbly: strs,
    fit: enumOf(['best', 'good', 'weak']),
  }) },
  recommendation: obj({
    model: str,
    summary: str,
    plans: { type: 'array', items: obj({
      plan: enumOf(PLAN_ORDER),
      monthlyPrice: { type: 'number' },
      includedMinutes: nullNum,
      overagePerMinute: nullNum,
      extraStaffPrice: nullNum,
      whatChanges: str,
    }) },
    why: strs,
    risks: strs,
    howToTest: strs,
  }),
  gapsAndOpportunities: strs,
});

// ─── Claude ───────────────────────────────────────────────────────────────────

let client = null;
const anthropic = () => (client = client || new Anthropic());

// One request, following pause_turn (long server-tool turns) to the end. With a schema
// the answer is parsed JSON (structured outputs), otherwise the text.
async function ask({ system, prompt, schema, tools, effort, maxTokens = 32000 }) {
  const messages = [{ role: 'user', content: prompt }];
  for (let turn = 0; turn < 8; turn++) {
    const stream = anthropic().beta.messages.stream({
      model: MODEL,
      max_tokens: maxTokens,
      betas: BETAS,
      fallbacks: 'default',
      system,
      messages,
      ...(tools ? { tools } : {}),
      output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }
    if (message.stop_reason === 'refusal') throw new Error('Claude declined this request');
    if (message.stop_reason === 'max_tokens') throw new Error('the answer was cut off (max_tokens)');
    const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('');
    if (!schema) return text;
    try { return JSON.parse(text); } catch { throw new Error('the answer was not valid JSON'); }
  }
  throw new Error('research did not finish after 8 turns');
}

const RESEARCH_SYSTEM = `You research the pricing of booking and AI-receptionist software for barbershops, hair salons and nail salons. Use web search and web fetch. Prefer each company's own pricing pages; note when prices shown are for the US rather than Canada. Never guess a price: if you can't find it, set price to null and say so in priceNote. Keep text short and factual.`;

// Two steps: research with web tools → notes; then notes → JSON (structured output).
// Asking for the JSON in the research call itself returned mostly empty fields.
async function researchCompetitor(c) {
  const pages = [c.url, c.pricingUrl, ...(c.pages || []).map(p => p.url)].filter(Boolean);
  const notes = await ask({
    system: RESEARCH_SYSTEM,
    prompt: `Research the current pricing of ${c.name} for a small barbershop or salon in Canada.
Start with these pages: ${pages.join(' , ')}${c.fetchPages === false ? ' (this site may block automated fetching; use web search results instead)' : ''}.
Write research notes covering:
1. Every plan tier: name, price, currency, billing basis (flat monthly, per staff member, billed annually), staff/location limit, main inclusions. Give CAD prices if the site shows them, and USD too if that's what's listed.
2. Usage-based fees on top: per text, per booking, per AI call or minute, payment processing %, marketplace or new-client commission, setup or contract fees.
3. Any AI receptionist / phone-answering product: name, price, which tiers can add it.
4. Whether they offer: AI phone answering, online booking page, text reminders, deposits/no-show fees, separate calendar per staff member, walk-in queue, client history, card payments/POS, a consumer marketplace, marketing tools.
5. The URLs you used.`,
    tools: [
      { type: 'web_search_20260209', name: 'web_search', max_uses: 6 },
      { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 8 },
    ],
    effort: 'medium',
  });
  return ask({
    system: 'You turn research notes into structured data. Copy facts exactly from the notes; never invent a price. Use an empty string or null when the notes do not say. Currency: CA$ or a Canadian page means CAD; a bare $ means USD unless the notes say it is Canadian. When the notes give both CAD and USD for a tier, use CAD and mention the USD price in priceNote.',
    prompt: `Company: ${c.name}\n\nResearch notes:\n${notes}\n\nFill in the JSON: one entry in tiers per plan tier (all of them), every usage fee, the AI receptionist product, the feature availability, and the source URLs.`,
    schema: RESEARCH_SCHEMA,
    effort: 'low',
    maxTokens: 16000,
  });
}

// ─── Bimbly's numbers ─────────────────────────────────────────────────────────

// Real cost per call minute from call_log (Vapi exact + Twilio), else the default
async function loadUnitCosts(supabase) {
  const unit = { ...DEFAULTS, source: 'defaults (not enough logged calls)' };
  try {
    const { data, error } = await supabase.from('call_log').select('duration_seconds, vapi_cost_usd').gt('duration_seconds', 0).limit(5000);
    if (error) throw error;
    const minutes = (data || []).reduce((t, c) => t + Number(c.duration_seconds) / 60, 0);
    if ((data || []).length >= 5 && minutes > 10) {
      const usd = data.reduce((t, c) => t + Number(c.vapi_cost_usd || 0), 0) + minutes * 0.0045;
      unit.costPerMinute = Math.round((usd * unit.usdToCad / minutes) * 1000) / 1000;
      unit.source = `${data.length} logged AI calls (${Math.round(minutes)} min)`;
    }
  } catch (err) {
    console.warn(`[pricing] call_log unavailable (${err.message}); using defaults`);
  }
  return unit;
}

/**
 * Monthly profit for one shop on a plan at `callsPerDay` (pure; tested).
 * plan: { monthlyPrice, includedMinutes?, overagePerMinute? }
 */
function monthlyProfit(plan, callsPerDay, unit = DEFAULTS) {
  const calls = callsPerDay * 30;
  const minutes = calls * unit.avgCallMinutes;
  const overage = plan.includedMinutes != null && plan.overagePerMinute
    ? Math.max(0, minutes - plan.includedMinutes) * plan.overagePerMinute : 0;
  const revenue = plan.monthlyPrice + overage;
  const cost = minutes * unit.costPerMinute
    + calls * unit.bookingRate * 2 * unit.costPerText
    + unit.numberMonthly
    + revenue * unit.stripePct + unit.stripeFixed;
  return Math.round((revenue - cost) * 100) / 100;
}

// Calls a day at which a plan stops making money (fixed price only), to 1 decimal
function breakEvenCallsPerDay(price, unit = DEFAULTS) {
  const perCall = unit.avgCallMinutes * unit.costPerMinute + unit.bookingRate * 2 * unit.costPerText;
  const net = price - price * unit.stripePct - unit.stripeFixed - unit.numberMonthly;
  return Math.round((net / perCall / 30) * 10) / 10;
}

const toCad = (tier, unit) => {
  if (tier.price == null) return null;
  if (tier.currency === 'CAD') return tier.price;
  if (tier.currency === 'USD') return Math.round(tier.price * unit.usdToCad * 100) / 100;
  return null;
};

// ─── Analysis ─────────────────────────────────────────────────────────────────

async function analyse(research, unit) {
  const bimbly = PLAN_ORDER.map(k => ({
    plan: k, name: PLAN_INFO[k].name, priceCadPerMonth: PLAN_INFO[k].price,
    teamMembers: PLAN_INFO[k].teamLimit === Infinity ? '5 or more' : `up to ${PLAN_INFO[k].teamLimit}`,
    features: PLAN_INFO[k].features, breakEvenCallsPerDay: breakEvenCallsPerDay(PLAN_INFO[k].price, unit),
  }));
  return ask({
    system: 'You are a pricing strategist for an early-stage Canadian SaaS. Be concrete and numerate, and plain-spoken: the reader is the founder, not a finance team. No em dashes.',
    prompt: `Bimbly (bimblyai.com) is an AI voice receptionist plus booking system for independent barbershops, hair salons and nail salons in Canada. The founder wants to know whether to change prices, and which pricing model fits best: fixed monthly, monthly + variable (usage), or another model.

BIMBLY'S PLANS TODAY (CAD/month, unlimited calls on every plan):
${JSON.stringify(bimbly, null, 1)}
Every plan includes: ${bimblyContext.everyPlanIncludes.join('; ')}
Live today: ${bimblyContext.keyFeatures.join('; ')}
Not built yet: ${bimblyContext.missingFeatures.join('; ') || 'nothing listed'}

BIMBLY'S REAL UNIT COSTS (CAD): ${unit.costPerMinute}/call minute (Vapi + Twilio, from ${unit.source}), ${unit.costPerText}/text, ${unit.numberMonthly}/month phone number per shop, Stripe ${unit.stripePct * 100}% + ${unit.stripeFixed}. Assume ${unit.avgCallMinutes} min per call and ${unit.bookingRate * 100}% of calls book (2 texts each). Shop call volumes are not known yet; they could be 1 to 20+ calls a day. On a fixed price with no call limit, a busy shop can cost more than it pays.

COMPETITORS (researched just now; prices as found, currency as stated; USD is 1:${unit.usdToCad} CAD):
${JSON.stringify(research, null, 1)}

Give: where each Bimbly plan sits against the closest competitor tiers (count an AI receptionist add-on in a competitor's price when Bimbly includes the equivalent); the pricing models worth considering for Bimbly, with which competitors use each; and one recommended model with concrete CAD prices per plan (includedMinutes and overagePerMinute when the model has usage, else null; extraStaffPrice when per-staff, else null). Base recommendations on the competitor prices and the unit costs above. Say how to test the change with real shops.`,
    schema: ANALYSIS_SCHEMA,
    effort: 'high',
  });
}

// ─── HTML ─────────────────────────────────────────────────────────────────────

const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cad = (n, d = 2) => (n == null ? '–' : `${n < 0 ? '−' : ''}C$${Math.abs(n).toFixed(d)}`);
const MODEL_LABEL = { fixed_monthly: 'Fixed monthly', per_staff: 'Per staff member', fixed_plus_usage: 'Monthly + usage', tiered_included_usage: 'Tiers with included usage', free_plus_fees: 'Free + fees', commission: 'Commission', custom_quote: 'Custom quote', other: 'Other' };
const AVAIL_LABEL = { yes: '✓', no: '✗', add_on: 'Add-on', beta: 'Beta', unknown: '?' };
const PER_LABEL = { month: '/mo', month_per_staff: '/staff/mo', month_billed_annually: '/mo (annual)', free: 'free', custom_quote: 'quote', other: '' };

function table(head, rows, cls = '') {
  return `<table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function buildHtml({ research, failed, analysis, unit, dateStr }) {
  const ok = research.filter(Boolean);
  const plan = k => PLAN_INFO[k];
  const rec = analysis.recommendation;
  const recByPlan = Object.fromEntries(rec.plans.map(p => [p.plan, p]));

  const priceRows = ok.flatMap(c => c.tiers.map((t, i) => [
    i === 0 ? `<strong>${esc(c.name)}</strong><div class="sub">${esc(MODEL_LABEL[c.pricingModel] || c.pricingModel)}</div>` : '',
    esc(t.tier),
    t.per === 'free' || t.price === 0 ? 'Free' : t.price == null ? `<span class="sub">${esc(t.priceNote || 'not published')}</span>` : `${esc(t.currency)} ${t.price}${esc(PER_LABEL[t.per] || '')}${t.currency !== 'CAD' && toCad(t, unit) != null ? `<div class="sub">≈ ${cad(toCad(t, unit))}</div>` : ''}`,
    esc(t.staffIncluded),
    esc(t.keyFeatures.slice(0, 4).join(' · ')),
    i === 0 ? `${esc(AVAIL_LABEL[c.aiReceptionist.offered] || c.aiReceptionist.offered)} ${esc(c.aiReceptionist.product)}<div class="sub">${esc(c.aiReceptionist.price)}</div>` : '',
    i === 0 ? esc(c.usageFees.map(f => `${f.fee}: ${f.amount}`).join('; ')) : '',
  ]));
  const bimblyRows = PLAN_ORDER.map((k, i) => [
    i === 0 ? '<strong>Bimbly</strong><div class="sub">Fixed monthly</div>' : '',
    plan(k).name, `CAD ${plan(k).price}/mo`, plan(k).teamLimit === Infinity ? '5+' : `up to ${plan(k).teamLimit}`,
    esc(plan(k).features.slice(0, 2).join(' · ')), i === 0 ? '✓ included, no call limit' : '', i === 0 ? 'none' : '',
  ]);

  const featureRows = [
    ['<strong>Bimbly</strong>', ...Object.keys(FEATURES).map(k => (['marketplace', 'payments_pos', 'marketing'].includes(k) ? '✗' : '✓'))],
    ...ok.map(c => [esc(c.name), ...Object.keys(FEATURES).map(k => AVAIL_LABEL[c.features[k]] || '?')]),
  ];

  const verdictLabel = { underpriced: 'Underpriced', about_right: 'About right', overpriced: 'Overpriced' };
  const positionRows = analysis.bimblyPositioning.map(p => [
    `<strong>${esc(plan(p.plan).name)}</strong><div class="sub">C$${plan(p.plan).price}/mo</div>`,
    esc(p.closestCompetitorTiers.join('; ')),
    `<span class="pill ${p.verdict}">${verdictLabel[p.verdict]}</span>`,
    esc(p.reasoning),
  ]);

  const modelRows = analysis.pricingModels.map(m => [
    `<strong>${esc(m.model)}</strong>${m.fit === 'best' ? ' <span class="pill best">Best fit</span>' : ''}`,
    esc(m.howItWorks), esc(m.competitorsUsingIt.join(', ')),
    `<ul>${m.prosForBimbly.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`,
    `<ul>${m.consForBimbly.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`,
  ]);

  const recRows = PLAN_ORDER.map(k => {
    const r = recByPlan[k];
    if (!r) return [plan(k).name, `C$${plan(k).price}`, '–', '–', '–', '–'];
    return [`<strong>${plan(k).name}</strong>`, `C$${plan(k).price}`, `<strong>C$${r.monthlyPrice}</strong>`,
      r.includedMinutes != null ? `${r.includedMinutes} min<div class="sub">≈ ${Math.round(r.includedMinutes / unit.avgCallMinutes / 30 * 10) / 10} calls/day</div>` : 'unlimited',
      r.overagePerMinute != null ? `C$${r.overagePerMinute}/min` : (r.extraStaffPrice != null ? `C$${r.extraStaffPrice}/extra staff` : '–'),
      esc(r.whatChanges)];
  });

  const profitRows = CALLS_PER_DAY.map(n => [
    `${n} call${n === 1 ? '' : 's'}/day<div class="sub">${Math.round(n * 30 * unit.avgCallMinutes)} min a month</div>`,
    ...PLAN_ORDER.flatMap(k => {
      const now = monthlyProfit({ monthlyPrice: plan(k).price }, n, unit);
      const r = recByPlan[k];
      const next = r ? monthlyProfit(r, n, unit) : null;
      const cell = v => `<span class="${v < 0 ? 'neg' : 'pos'}">${cad(v)}</span>`;
      return [cell(now), next == null ? '–' : cell(next)];
    }),
  ]);

  const list = items => `<ul>${items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const sources = ok.map(c => `<li><strong>${esc(c.name)}</strong> (${esc(c.confidence)} confidence): ${c.sources.slice(0, 5).map(u => /^https?:\/\//.test(u) ? `<a href="${esc(u)}">${esc(u.replace(/^https?:\/\//, '').slice(0, 60))}</a>` : esc(u)).join(', ')}</li>`).join('');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bimbly pricing comparison ${dateStr}</title>
<style>
  body{margin:0;background:#f8fafc;color:#111827;font:14px/1.55 system-ui,-apple-system,sans-serif}
  .wrap{max-width:1200px;margin:0 auto;padding:28px 20px 60px}
  header{background:#0f172a;color:#fff;border-radius:10px;padding:22px 26px;margin-bottom:22px}
  header .k{font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#94a3b8}
  header h1{margin:4px 0 2px;font-size:22px} header .d{color:#94a3b8;font-size:12px}
  h2{font-size:17px;margin:30px 0 10px} p{margin:0 0 10px}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px 18px;margin-bottom:14px}
  .scroll{overflow-x:auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px}
  table{border-collapse:collapse;width:100%;font-size:13px}
  th{background:#f1f5f9;text-align:left;padding:9px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#475569;white-space:nowrap}
  td{padding:9px 10px;border-top:1px solid #eef2f7;vertical-align:top}
  table.num td:not(:first-child),table.num th:not(:first-child){text-align:right;white-space:nowrap}
  table.matrix td:not(:first-child),table.matrix th:not(:first-child){text-align:center}
  .sub{font-size:12px;color:#64748b} ul{margin:0;padding-left:18px}
  .pill{display:inline-block;font-size:11px;font-weight:700;padding:2px 9px;border-radius:99px;border:1px solid}
  .underpriced{background:#fff7ed;color:#9a3412;border-color:#fed7aa}.about_right{background:#f0fdf4;color:#166534;border-color:#bbf7d0}
  .overpriced{background:#fef2f2;color:#991b1b;border-color:#fecaca}.best{background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe}
  .pos{color:#15803d}.neg{color:#b91c1c} .lead{font-size:15px}
</style></head><body><div class="wrap">
<header><div class="k">bimblyai</div><h1>Pricing comparison</h1><div class="d">${esc(dateStr)} · ${ok.length} competitors · prices as published today</div></header>

<div class="card"><p class="lead">${esc(analysis.executiveSummary)}</p></div>

<h2>Recommendation: ${esc(rec.model)}</h2>
<div class="card"><p>${esc(rec.summary)}</p></div>
<div class="scroll">${table(['Plan', 'Today', 'Recommended', 'Included', 'Usage / extras', 'What changes'], recRows)}</div>
<div class="card" style="margin-top:12px"><strong>Why</strong>${list(rec.why)}<br><strong>Risks</strong>${list(rec.risks)}<br><strong>How to test it</strong>${list(rec.howToTest)}</div>

<h2>Profit per shop per month: today vs recommended</h2>
<p class="sub">Calculated from Bimbly's real costs (${cad(unit.costPerMinute, 3)} per call minute from ${esc(unit.source)}, ${cad(unit.costPerText, 3)} per text, ${unit.avgCallMinutes} min per call, ${Math.round(unit.bookingRate * 100)}% of calls book, phone number and Stripe fees). Fixed monthly costs (hosting etc.) not included.</p>
<div class="scroll">${table(['Calls', ...PLAN_ORDER.flatMap(k => [`${plan(k).name} today`, `${plan(k).name} recommended`])], profitRows, 'num')}</div>

<h2>Where each Bimbly plan sits</h2>
<div class="scroll">${table(['Bimbly plan', 'Closest competitor tiers', 'Verdict', 'Why'], positionRows)}</div>

<h2>Pricing models</h2>
<div class="scroll">${table(['Model', 'How it works', 'Who uses it', 'For Bimbly', 'Against'], modelRows)}</div>

<h2>Prices and plans, side by side</h2>
<p class="sub">Prices in the currency each company shows (USD converted at 1:${unit.usdToCad}). “Usage fees” are charged on top of the plan.</p>
<div class="scroll">${table(['Company', 'Tier', 'Price', 'Staff', 'Includes', 'AI receptionist', 'Usage fees'], [...bimblyRows, ...priceRows])}</div>

<h2>Features</h2>
<div class="scroll">${table(['', ...Object.values(FEATURES)], featureRows, 'matrix')}</div>

<h2>Gaps and opportunities</h2>
<div class="card">${list(analysis.gapsAndOpportunities)}</div>

<h2>Sources</h2>
<div class="card"><ul>${sources}</ul>${failed.length ? `<p class="sub" style="margin-top:8px">Not researched (errors): ${esc(failed.join('; '))}</p>` : ''}<p class="sub" style="margin-top:8px">Researched by ${esc(MODEL)} with web search. Check prices on the source pages before acting; some companies show US prices.</p></div>
</div></body></html>`;
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

async function generatePricingReport({ list = competitors } = {}) {
  const started = Date.now();
  const dateStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY);
  const unit = await loadUnitCosts(supabase);
  console.log(`[pricing] ${list.length} competitors, cost per minute C$${unit.costPerMinute} (${unit.source})`);

  const failed = [];
  const research = await mapLimit(list, CONCURRENCY, async c => {
    try {
      const r = await researchCompetitor(c);
      console.log(`[pricing] researched ${c.name}: ${r.tiers.length} tiers`);
      return r;
    } catch (err) {
      console.error(`[pricing] ${c.name} failed: ${err.message}`);
      failed.push(`${c.name} (${err.message})`);
      return null;
    }
  });
  if (!research.some(Boolean)) throw new Error('no competitor could be researched');

  console.log('[pricing] analysing…');
  const analysis = await analyse(research.filter(Boolean), unit);
  const html = buildHtml({ research, failed, analysis, unit, dateStr });

  const { data, error } = await supabase.from('competitor_report_log').insert({
    run_date: dateStr,
    report_type: 'pricing',
    changes_detected: research.filter(Boolean).length,
    email_sent: false,
    report_summary: `Pricing comparison: ${analysis.recommendation.model}. ${analysis.executiveSummary}`.slice(0, 2000),
    report_html: html,
  }).select('id').single();
  if (error) throw new Error(`couldn't save the report: ${error.message}`);
  console.log(`[pricing] saved ${data.id} in ${Math.round((Date.now() - started) / 1000)}s`);
  return { id: data.id, html };
}

module.exports = { generatePricingReport, researchCompetitor, analyse, loadUnitCosts, monthlyProfit, breakEvenCallsPerDay, buildHtml, toCad, RESEARCH_SCHEMA, ANALYSIS_SCHEMA, DEFAULTS, FEATURES };

if (require.main === module) {
  generatePricingReport().then(() => process.exit(0)).catch(err => { console.error('[pricing] failed:', err.message); process.exit(1); });
}
