'use strict';

/**
 * adminData — fetches everything the admin console needs and builds the report.
 * Texts come from Twilio (per shop number, Twilio's own price) and payments from
 * Stripe (paid invoices); both are cached for 10 minutes so the page stays fast.
 * A source that fails is reported in `warnings` and counted as zero, never fatal.
 */

const axios = require('axios');
const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');
const { fetchAll } = require('./fetchAll');
const { syncFromVapi } = require('./callLog');
const { buildReport, resolvePeriod, RATES } = require('./adminStats');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

function stripeClient() {
  const key = process.env.TEST_MODE === 'true' ? process.env.STRIPE_TEST_SECRET_KEY : process.env.STRIPE_SECRET_KEY;
  return key ? Stripe(key) : null;
}

// Texts sent from one shop number in [from, to]: { count, costUsd }
async function textsFrom(number, from, to) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = { username: sid, password: process.env.TWILIO_AUTH_TOKEN };
  const day = iso => new Date(iso).toISOString().slice(0, 10);
  let url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json?` +
    new URLSearchParams({ From: number, 'DateSent>': day(from), PageSize: '1000' });
  let count = 0;
  let costUsd = 0;
  for (let page = 0; url && page < 20; page++) {
    const { data } = await axios.get(url, { auth, timeout: 20000 });
    for (const m of data.messages || []) {
      const sent = m.date_sent || m.date_created;
      if (!sent || new Date(sent) > new Date(to) || new Date(sent) < new Date(from)) continue;
      const segments = parseInt(m.num_segments, 10) || 1;
      count += 1;
      const price = m.price != null ? Math.abs(parseFloat(m.price)) : NaN;
      costUsd += Number.isFinite(price) && price > 0 ? price : segments * RATES.smsFallbackUsd;
    }
    url = data.next_page_uri ? `https://api.twilio.com${data.next_page_uri}` : null;
  }
  return { count, costUsd };
}

// Paid Stripe invoices for one customer in [from, to]: { grossCad, invoices }
async function paidBy(stripe, customer, from, to) {
  let grossCad = 0;
  let invoices = 0;
  const list = stripe.invoices.list({
    customer, status: 'paid', limit: 100,
    created: { gte: Math.floor(new Date(from) / 1000), lte: Math.floor(new Date(to) / 1000) },
  });
  for await (const inv of list) {
    if (!inv.amount_paid) continue;
    const amount = inv.amount_paid / 100;
    grossCad += String(inv.currency).toLowerCase() === 'usd' ? amount * RATES.usdToCad : amount;
    invoices += 1;
  }
  return { grossCad, invoices };
}

// call_log has no id column (fetchAll orders by id), so page by call_id here
async function callsSince(from) {
  const rows = [];
  for (let start = 0; start < 200000; start += 1000) {
    const { data, error } = await supabase.from('call_log')
      .select('call_id, business_id, started_at, duration_seconds, vapi_cost_usd')
      .gte('started_at', from).order('call_id', { ascending: true }).range(start, start + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { data: rows, error: null };
}

async function loadReport(periodKey) {
  const period = resolvePeriod(periodKey);
  const warnings = [];

  try { await syncFromVapi(); } catch (err) { warnings.push(`Couldn't fetch the newest calls from Vapi (${err.message}); showing the calls already logged.`); }

  // Shop health compares the last two weeks, so always load at least 30 days of calls
  const callsFrom = new Date(Math.min(new Date(period.from).getTime(), Date.now() - 30 * 86400000)).toISOString();
  const [bizRes, bookingRes, clientRes, callRes, serviceRes, fixedRes] = await Promise.all([
    supabase.from('businesses').select('id, name, email, plan, subscription_status, is_active, twilio_phone, stripe_customer_id, stripe_subscription_id, trial_ends_at, created_at, admin_exclude, last_seen_at'),
    fetchAll(() => supabase.from('bookings').select('id, business_id, source, vapi_call_id, customer_phone, customer_name, status, created_at')),
    fetchAll(() => supabase.from('clients').select('id, business_id')),
    callsSince(callsFrom),
    fetchAll(() => supabase.from('services').select('id, business_id')),
    supabase.from('admin_fixed_costs').select('id, name, amount, currency, started_on, ended_on'),
  ]);
  for (const r of [bizRes, bookingRes, clientRes, callRes]) if (r.error) throw r.error;
  let serviceCounts = null; // unknown → no "empty menu" warning
  if (!serviceRes.error) {
    serviceCounts = {};
    for (const sv of serviceRes.data || []) serviceCounts[sv.business_id] = (serviceCounts[sv.business_id] || 0) + 1;
  }
  const businesses = bizRes.data || [];

  const clientCounts = {};
  for (const c of clientRes.data || []) clientCounts[c.business_id] = (clientCounts[c.business_id] || 0) + 1;

  const sms = {};
  const paid = {};
  const stripe = stripeClient();
  const stamp = `${period.key}|${new Date(period.to).toISOString().slice(0, 13)}`; // cache per period, refreshed hourly at most
  await Promise.all(businesses.map(async biz => {
    if (biz.twilio_phone && process.env.TWILIO_ACCOUNT_SID) {
      try { sms[biz.id] = await cached(`sms|${biz.twilio_phone}|${stamp}`, () => textsFrom(biz.twilio_phone, period.from, period.to)); }
      catch (err) { warnings.push(`Couldn't load texts for ${biz.name} from Twilio (${err.message}).`); }
    }
    if (biz.stripe_customer_id && stripe) {
      try { paid[biz.id] = await cached(`paid|${biz.stripe_customer_id}|${stamp}`, () => paidBy(stripe, biz.stripe_customer_id, period.from, period.to)); }
      catch (err) {
        warnings.push(/No such customer/i.test(err.message)
          ? `${biz.name}: its Stripe customer isn't in this Stripe account (${process.env.TEST_MODE === 'true' ? 'test' : 'live'} mode), probably a signup made in the other mode. Counted as C$0 paid.`
          : `Couldn't load payments for ${biz.name} from Stripe (${err.message}).`);
      }
    }
  }));

  const report = buildReport({ businesses, calls: callRes.data || [], bookings: bookingRes.data || [], clientCounts, serviceCounts, sms, paid, fixedCosts: fixedRes.error ? [] : fixedRes.data || [], period });
  if (fixedRes.error) warnings.push(`Couldn't load your fixed costs (${fixedRes.error.message}), so profit leaves them out.`);
  report.warnings = warnings;
  const { data: oldest } = await supabase.from('call_log').select('started_at').order('started_at', { ascending: true }).limit(1);
  report.callLogSince = oldest && oldest[0] ? oldest[0].started_at : null;
  return report;
}

module.exports = { loadReport, textsFrom, paidBy };
