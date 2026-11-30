'use strict';

/**
 * adminStats — the numbers behind the admin console: per shop and in total, for a period.
 *
 *   revenue  what Stripe actually charged the shop in the period (paid invoices)
 *   costs    Vapi (exact, per call from call_log) + Twilio call minutes + texts
 *            (Twilio's own price per message) + the shop's phone number + Stripe fees
 *   profit   revenue − costs
 *   MRR      the plan price for shops with a live paid subscription
 *
 * Money is shown in CAD (plans are sold in CAD); USD costs use USD_TO_CAD.
 * buildReport() is pure (tested); loadReport() fetches everything and calls it.
 */

const { DateTime } = require('luxon');
const { PLAN_INFO } = require('../dashboard/plans');
const { phoneKey } = require('./clientService');
const { isLockedAccount } = require('./lockedAccounts');

const TZ = 'America/Toronto';

// Unit costs not reported per call/message (USD unless noted). Checked against the
// Twilio account's usage records on 2026-11-29.
const RATES = {
  usdToCad: Number(process.env.USD_TO_CAD) || 1.38,
  twilioVoicePerMinUsd: 0.0045,   // inbound local minutes incl. media stream
  smsFallbackUsd: 0.013,          // per segment incl. carrier fee, when Twilio has no price yet
  numberMonthlyUsd: 1.15,         // CA local number
  stripePct: 0.029,               // Stripe card fee (CAD charges)
  stripeFixedCad: 0.30,
};

const PERIODS = {
  this_month: 'This month',
  last_month: 'Last month',
  last_30: 'Last 30 days',
  last_90: 'Last 90 days',
  all: 'All time',
};

// period key → { key, label, from, to } (ISO, shop time zone Toronto)
function resolvePeriod(key, now = DateTime.now().setZone(TZ)) {
  const k = PERIODS[key] ? key : 'this_month';
  let from;
  let to = now;
  if (k === 'this_month') from = now.startOf('month');
  else if (k === 'last_month') { from = now.minus({ months: 1 }).startOf('month'); to = from.endOf('month'); }
  else if (k === 'last_30') from = now.minus({ days: 30 }).startOf('day');
  else if (k === 'last_90') from = now.minus({ days: 90 }).startOf('day');
  else from = DateTime.fromISO('2026-01-01', { zone: TZ });
  return { key: k, label: PERIODS[k], from: from.toISO(), to: to.toISO() };
}

// Where a booking came from
function bookingChannel(b) {
  if (b.source === 'online') return 'online';
  if (b.source === 'manual') return 'shop';
  if (b.source === 'walk_in') return 'walk_in';
  return 'ai_call'; // 'voice', or older phone bookings saved without a source
}
const FROM_BIMBLY = new Set(['ai_call', 'online']);

function shopKind(biz) {
  if (isLockedAccount(biz.email)) return 'demo';
  if (biz.admin_exclude) return 'test';
  if (!biz.is_active || biz.subscription_status === 'pending') return 'unfinished';
  return 'customer';
}

function statusLabel(biz) {
  const kind = shopKind(biz);
  if (kind === 'demo') return 'Demo';
  if (kind === 'unfinished') return 'Signup not finished';
  const s = biz.subscription_status || 'inactive';
  if (s === 'trial' || s === 'trialing') {
    return biz.trial_ends_at ? `Trial until ${DateTime.fromISO(new Date(biz.trial_ends_at).toISOString()).setZone(TZ).toFormat('LLL d')}` : 'Trial';
  }
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

const round2 = n => Math.round(n * 100) / 100;
const DAY = 86400000;
const DAYS_PER_MONTH = 30.44;

/**
 * Fixed monthly costs (admin_fixed_costs rows) for [from, to], in CAD.
 * Each is spread by day over the part of the period it was paid for:
 * from started_on (start of day, Toronto) to ended_on (end of day) or now.
 * monthly = what the ones still running cost per month today.
 */
function fixedCostsFor(rows, from, to, { usdToCad = RATES.usdToCad, now = new Date() } = {}) {
  const day = (d, end) => {
    const dt = DateTime.fromISO(String(d).slice(0, 10), { zone: TZ });
    return (end ? dt.endOf('day') : dt.startOf('day')).toMillis();
  };
  const f = new Date(from).getTime();
  const t = new Date(to).getTime();
  const items = (rows || []).map(r => {
    const monthlyCad = Number(r.amount || 0) * (r.currency === 'USD' ? usdToCad : 1);
    const start = Math.max(f, day(r.started_on, false));
    const end = Math.min(t, r.ended_on ? day(r.ended_on, true) : t);
    const periodCad = end > start ? monthlyCad * ((end - start) / DAY) / DAYS_PER_MONTH : 0;
    const running = day(r.started_on, false) <= now.getTime() && (!r.ended_on || day(r.ended_on, true) >= now.getTime());
    return { id: r.id, name: r.name, monthlyCad: round2(monthlyCad), periodCad: round2(periodCad), running };
  });
  return {
    items,
    total: round2(items.reduce((a, i) => a + i.periodCad, 0)),
    monthly: round2(items.filter(i => i.running).reduce((a, i) => a + i.monthlyCad, 0)),
  };
}

/**
 * Why a shop needs a look, most serious first: [{ level: 'urgent'|'warn'|'info', text }].
 * Only real customers and unfinished signups; demo and test shops never need attention.
 * week = { last7, prev7, everCalled }: calls in the last 7 days, the 7 before, any ever.
 */
function shopAttention(biz, { week = {}, serviceCount = null, now = new Date() } = {}) {
  const kind = shopKind(biz);
  const out = [];
  const daysAgo = iso => Math.floor((now - new Date(iso)) / DAY);
  const fmt = iso => DateTime.fromISO(new Date(iso).toISOString()).setZone(TZ).toFormat('LLL d');
  if (kind === 'unfinished') {
    out.push({ level: 'info', text: `Started signup ${fmt(biz.created_at)} but didn't finish checkout. Worth a personal email.` });
    return out;
  }
  if (kind !== 'customer') return out;

  const status = biz.subscription_status || '';
  if (['past_due', 'unpaid'].includes(status)) out.push({ level: 'urgent', text: 'Payment failed. Stripe is retrying the card.' });
  if (['canceled', 'cancelled'].includes(status)) out.push({ level: 'urgent', text: 'Subscription cancelled.' });
  if (!biz.twilio_phone) out.push({ level: 'urgent', text: 'No AI phone number, so no calls can reach the receptionist.' });
  if (['trial', 'trialing'].includes(status) && biz.trial_ends_at) {
    const left = Math.ceil((new Date(biz.trial_ends_at) - now) / DAY);
    if (left < 0) out.push({ level: 'urgent', text: `Trial ended ${fmt(biz.trial_ends_at)} but the shop is still on trial. Check Stripe.` });
    else if (left <= 7) out.push({ level: 'warn', text: `Trial ends ${fmt(biz.trial_ends_at)} (${left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`}).` });
  }
  if (serviceCount === 0) out.push({ level: 'warn', text: 'No services on the menu, so the AI can\'t quote or book anything.' });

  const { last7 = 0, prev7 = 0, everCalled = false } = week;
  const shopAgeDays = biz.created_at ? daysAgo(biz.created_at) : 0;
  if (prev7 >= 4 && last7 <= prev7 / 2) {
    out.push({ level: 'warn', text: `Calls down ${Math.round((1 - last7 / prev7) * 100)}%: ${last7} in the last 7 days, ${prev7} the week before.` });
  } else if (last7 === 0 && everCalled && shopAgeDays >= 14) {
    out.push({ level: 'warn', text: 'No calls in the last 7 days.' });
  }
  if (biz.last_seen_at && daysAgo(biz.last_seen_at) >= 14) {
    out.push({ level: 'warn', text: `Hasn't opened the dashboard in ${daysAgo(biz.last_seen_at)} days.` });
  }
  const rank = { urgent: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
const inRange = (iso, from, to) => !!iso && iso >= from && iso <= to;

/**
 * businesses: rows from businesses
 * calls:      call_log rows (any dates; filtered to the period here)
 * bookings:   ALL bookings (id, business_id, source, vapi_call_id, customer_phone, customer_name, status, created_at)
 * clientCounts: { businessId: number }
 * sms:        { businessId: { count, costUsd } } for the period
 * paid:       { businessId: { grossCad, invoices } } for the period
 */
function buildReport({ businesses, calls, bookings, clientCounts = {}, serviceCounts = null, sms = {}, paid = {}, fixedCosts = [], period, rates = RATES, now = new Date() }) {
  const fx = rates.usdToCad;
  const from = new Date(period.from).toISOString();
  const to = new Date(Math.min(new Date(period.to).getTime(), now.getTime())).toISOString();

  // Last 7 days vs the 7 before, whatever the period (for shop health)
  const week = {};
  for (const c of calls || []) {
    if (!c.business_id) continue;
    const age = (now - new Date(c.started_at)) / DAY;
    const w = week[c.business_id] = week[c.business_id] || { last7: 0, prev7: 0, everCalled: true };
    if (age >= 0 && age < 7) w.last7 += 1;
    else if (age >= 7 && age < 14) w.prev7 += 1;
  }

  const callsBy = {};
  for (const c of calls || []) {
    if (!c.business_id || !inRange(new Date(c.started_at).toISOString(), from, to)) continue;
    (callsBy[c.business_id] = callsBy[c.business_id] || []).push(c);
  }
  const bookingsBy = {};
  for (const b of bookings || []) {
    if (b.status === 'cancelled') continue;
    (bookingsBy[b.business_id] = bookingsBy[b.business_id] || []).push(b);
  }

  let rawMinutes = 0;   // across every shop, unrounded, for cost per minute
  let rawCallCost = 0;
  let rawCalls = 0;
  let rawTexts = 0;
  let rawTextCost = 0;
  const shops = (businesses || []).map(biz => {
    const kind = shopKind(biz);
    const myCalls = callsBy[biz.id] || [];
    const minutes = myCalls.reduce((t, c) => t + Number(c.duration_seconds || 0) / 60, 0);
    const vapiUsd = myCalls.reduce((t, c) => t + Number(c.vapi_cost_usd || 0), 0);

    const all = (bookingsBy[biz.id] || []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const inPeriod = all.filter(b => inRange(new Date(b.created_at).toISOString(), from, to));
    const channels = { ai_call: 0, online: 0, shop: 0, walk_in: 0 };
    for (const b of inPeriod) channels[bookingChannel(b)] += 1;
    const bookedCallIds = new Set(all.map(b => b.vapi_call_id).filter(Boolean));
    const callsThatBooked = myCalls.filter(c => bookedCallIds.has(c.call_id)).length;

    // A customer "came from Bimbly" if their first booking at this shop was an AI call or online
    const firstByCustomer = new Map();
    for (const b of all) {
      const key = phoneKey(b.customer_phone) || `name:${String(b.customer_name || '').trim().toLowerCase()}`;
      if (key === 'name:' || firstByCustomer.has(key)) continue;
      firstByCustomer.set(key, b);
    }
    let newFromBimbly = 0;
    let allTimeFromBimbly = 0;
    for (const first of firstByCustomer.values()) {
      if (!FROM_BIMBLY.has(bookingChannel(first))) continue;
      allTimeFromBimbly += 1;
      if (inRange(new Date(first.created_at).toISOString(), from, to)) newFromBimbly += 1;
    }

    // Phone number: billed monthly while the shop has one (only the days it existed in the period)
    const start = Math.max(new Date(from).getTime(), new Date(biz.created_at || from).getTime());
    const days = Math.max(0, (new Date(to).getTime() - start) / 86400000);
    const numberCad = biz.twilio_phone ? rates.numberMonthlyUsd * fx * (days / 30.44) : 0;

    const p = paid[biz.id] || { grossCad: 0, invoices: 0 };
    const stripeFees = p.invoices ? p.grossCad * rates.stripePct + p.invoices * rates.stripeFixedCad : 0;
    const s = sms[biz.id] || { count: 0, costUsd: 0 };

    const costs = {
      vapi: vapiUsd * fx,
      callMinutes: minutes * rates.twilioVoicePerMinUsd * fx,
      texts: s.costUsd * fx,
      phoneNumber: numberCad,
      stripeFees,
    };
    const totalCost = Object.values(costs).reduce((t, v) => t + v, 0);
    rawMinutes += minutes;
    rawCallCost += costs.vapi + costs.callMinutes;
    rawCalls += myCalls.length;
    rawTexts += s.count;
    rawTextCost += costs.texts;
    const plan = PLAN_INFO[biz.plan] || PLAN_INFO.solo;
    const paying = !!biz.stripe_subscription_id && ['active', 'past_due'].includes(biz.subscription_status);

    return {
      id: biz.id,
      name: biz.name,
      email: biz.email,
      kind,
      status: statusLabel(biz),
      plan: plan.name,
      planPrice: plan.price,
      mrr: paying ? plan.price : 0,
      excluded: kind !== 'customer',
      adminExclude: !!biz.admin_exclude,
      signedUp: biz.created_at,
      lastSeenAt: biz.last_seen_at || null,
      callsLast7: (week[biz.id] || {}).last7 || 0,
      attention: shopAttention(biz, { week: week[biz.id], serviceCount: serviceCounts ? (serviceCounts[biz.id] || 0) : null, now }),
      calls: myCalls.length,
      minutes: round2(minutes),
      avgCallMinutes: myCalls.length ? round2(minutes / myCalls.length) : 0,
      callsThatBooked,
      texts: s.count,
      bookings: channels,
      totalBookings: inPeriod.length,
      newCustomersFromBimbly: newFromBimbly,
      allTimeCustomersFromBimbly: allTimeFromBimbly,
      totalClients: clientCounts[biz.id] || 0,
      revenue: round2(p.grossCad),
      costs: Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, round2(v)])),
      totalCost: round2(totalCost),
      profit: round2(p.grossCad - totalCost),
      costPerCall: myCalls.length ? round2((costs.vapi + costs.callMinutes) / myCalls.length) : 0,
    };
  });

  const order = { customer: 0, unfinished: 1, test: 2, demo: 3 };
  shops.sort((a, b) => order[a.kind] - order[b.kind] || b.revenue - a.revenue || b.calls - a.calls || a.name.localeCompare(b.name));

  const sum = (list, f) => round2(list.reduce((t, s) => t + f(s), 0));
  const counted = shops.filter(s => !s.excluded);
  const excluded = shops.filter(s => s.excluded);

  // Calls and bookings per day (counted shops only)
  const countedIds = new Set(counted.map(s => s.id));
  const daily = {};
  const dayOf = iso => DateTime.fromISO(new Date(iso).toISOString()).setZone(TZ).toISODate();
  for (const [bid, list] of Object.entries(callsBy)) {
    if (!countedIds.has(bid)) continue;
    for (const c of list) { const d = dayOf(c.started_at); (daily[d] = daily[d] || { calls: 0, ai_call: 0, online: 0, shop: 0, walk_in: 0 }).calls += 1; }
  }
  for (const [bid, list] of Object.entries(bookingsBy)) {
    if (!countedIds.has(bid)) continue;
    for (const b of list) {
      if (!inRange(new Date(b.created_at).toISOString(), from, to)) continue;
      const d = dayOf(b.created_at);
      (daily[d] = daily[d] || { calls: 0, ai_call: 0, online: 0, shop: 0, walk_in: 0 })[bookingChannel(b)] += 1;
    }
  }

  const fixed = fixedCostsFor(fixedCosts, from, to, { usdToCad: fx, now });
  const shopCosts = sum(counted, s => s.totalCost);
  const shopProfit = sum(counted, s => s.profit);

  return {
    period: { ...period, to },
    fixedCosts: fixed.items,
    generatedAt: now.toISOString(),
    rates,
    totals: {
      shops: counted.length,
      payingShops: counted.filter(s => s.mrr > 0).length,
      trialShops: counted.filter(s => /^Trial/.test(s.status)).length,
      mrr: sum(counted, s => s.mrr),
      revenue: sum(counted, s => s.revenue),
      costs: round2(shopCosts + fixed.total),  // shop costs + fixed costs
      shopCosts,
      fixedCosts: fixed.total,                  // for this period
      fixedMonthly: fixed.monthly,              // per month, the ones still running
      profit: round2(shopProfit - fixed.total), // after fixed costs
      profitBeforeFixed: shopProfit,
      calls: counted.reduce((t, s) => t + s.calls, 0),
      minutes: sum(counted, s => s.minutes),
      texts: counted.reduce((t, s) => t + s.texts, 0),
      bookings: ['ai_call', 'online', 'shop', 'walk_in'].reduce((o, k) => ({ ...o, [k]: counted.reduce((t, s) => t + s.bookings[k], 0) }), {}),
      newCustomersFromBimbly: counted.reduce((t, s) => t + s.newCustomersFromBimbly, 0),
      excludedShops: excluded.length,
      excludedCosts: sum(excluded, s => s.totalCost),
      // Across every shop (demo calls cost the same), for the pricing calculator
      costPerMinute: rawMinutes ? Math.round(rawCallCost / rawMinutes * 1000) / 1000 : null,
      avgCallMinutes: rawCalls ? round2(rawMinutes / rawCalls) : null,
      costPerText: rawTexts ? Math.round(rawTextCost / rawTexts * 1000) / 1000 : null,
    },
    daily: Object.entries(daily).sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
    shops,
    plans: Object.fromEntries(Object.entries(PLAN_INFO).map(([k, v]) => [k, { name: v.name, price: v.price }])),
  };
}

module.exports = { buildReport, resolvePeriod, bookingChannel, shopKind, shopAttention, fixedCostsFor, RATES, PERIODS, TZ };
