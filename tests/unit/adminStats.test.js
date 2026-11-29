'use strict';

const { buildReport, resolvePeriod, bookingChannel } = require('../../server/adminStats');
const { toRow } = require('../../server/callLog');
const { DateTime } = require('luxon');

const RATES = { usdToCad: 1.4, twilioVoicePerMinUsd: 0.005, smsFallbackUsd: 0.01, numberMonthlyUsd: 1, stripePct: 0.03, stripeFixedCad: 0.3 };
const PERIOD = { key: 'this_month', label: 'This month', from: '2026-11-01T00:00:00.000-04:00', to: '2026-11-30T23:59:59.000-05:00' };
const NOW = new Date('2026-12-01T12:00:00Z');

const shop = over => ({
  id: 'b1', name: 'Real Shop', email: 'owner@shop.ca', plan: 'starter', subscription_status: 'active', is_active: true,
  twilio_phone: '+16475550000', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', created_at: '2026-10-01T00:00:00Z', admin_exclude: false, ...over,
});

test('booking channels', () => {
  expect(bookingChannel({ source: 'online' })).toBe('online');
  expect(bookingChannel({ source: 'manual' })).toBe('shop');
  expect(bookingChannel({ source: 'walk_in' })).toBe('walk_in');
  expect(bookingChannel({ source: null, vapi_call_id: 'c1' })).toBe('ai_call');
  expect(bookingChannel({ source: 'voice' })).toBe('ai_call');
});

test('per-shop revenue, costs and profit', () => {
  const r = buildReport({
    businesses: [shop()],
    calls: [
      { call_id: 'c1', business_id: 'b1', started_at: '2026-11-10T15:00:00Z', duration_seconds: 120, vapi_cost_usd: 0.3 },
      { call_id: 'c2', business_id: 'b1', started_at: '2026-11-11T15:00:00Z', duration_seconds: 60, vapi_cost_usd: 0.2 },
      { call_id: 'old', business_id: 'b1', started_at: '2026-10-20T15:00:00Z', duration_seconds: 600, vapi_cost_usd: 5 }, // before the period
    ],
    bookings: [
      { id: 'k1', business_id: 'b1', source: null, vapi_call_id: 'c1', customer_phone: '+16475551111', customer_name: 'A', status: 'confirmed', created_at: '2026-11-10T15:02:00Z' },
      { id: 'k2', business_id: 'b1', source: 'online', customer_phone: '647-555-2222', customer_name: 'B', status: 'confirmed', created_at: '2026-11-12T15:00:00Z' },
      { id: 'k3', business_id: 'b1', source: 'manual', customer_phone: '6475553333', customer_name: 'C', status: 'confirmed', created_at: '2026-11-13T15:00:00Z' },
      { id: 'k4', business_id: 'b1', source: 'online', customer_phone: '6475553333', customer_name: 'C', status: 'confirmed', created_at: '2026-11-14T15:00:00Z' }, // C came via the shop first
      { id: 'k5', business_id: 'b1', source: 'online', customer_phone: '6475554444', customer_name: 'D', status: 'cancelled', created_at: '2026-11-14T15:00:00Z' }, // not counted
    ],
    clientCounts: { b1: 12 },
    sms: { b1: { count: 4, costUsd: 0.05 } },
    paid: { b1: { grossCad: 99, invoices: 1 } },
    period: PERIOD, rates: RATES, now: NOW,
  });
  const s = r.shops[0];
  expect(s.calls).toBe(2);
  expect(s.minutes).toBe(3);
  expect(s.callsThatBooked).toBe(1);
  expect(s.bookings).toEqual({ ai_call: 1, online: 2, shop: 1, walk_in: 0 });
  expect(s.newCustomersFromBimbly).toBe(2); // A (AI call) and B (online); C's first booking was by the shop
  expect(s.totalClients).toBe(12);
  expect(s.mrr).toBe(99);
  expect(s.costs.vapi).toBeCloseTo(0.5 * 1.4, 2);
  expect(s.costs.callMinutes).toBeCloseTo(3 * 0.005 * 1.4, 2);
  expect(s.costs.texts).toBeCloseTo(0.07, 2);
  expect(s.costs.stripeFees).toBeCloseTo(99 * 0.03 + 0.3, 2);
  expect(s.costs.phoneNumber).toBeGreaterThan(1.3); // about a month of the number
  expect(s.profit).toBeCloseTo(99 - s.totalCost, 2);
  expect(r.totals.revenue).toBe(99);
  expect(r.totals.calls).toBe(2);
});

test('demo, test and unfinished shops are listed but left out of the totals', () => {
  const r = buildReport({
    businesses: [
      shop(),
      shop({ id: 'demo', name: 'Framar', email: 'demo@bimblyai.com', stripe_subscription_id: null }),
      shop({ id: 'mine', name: 'My test', admin_exclude: true }),
      shop({ id: 'new', name: 'Half signup', is_active: false, subscription_status: 'pending', twilio_phone: null }),
    ],
    calls: [{ call_id: 'd1', business_id: 'demo', started_at: '2026-11-10T15:00:00Z', duration_seconds: 300, vapi_cost_usd: 1 }],
    bookings: [], period: PERIOD, rates: RATES, now: NOW,
  });
  expect(r.totals.shops).toBe(1);
  expect(r.totals.calls).toBe(0);
  expect(r.totals.excludedShops).toBe(3);
  expect(r.totals.excludedCosts).toBeGreaterThan(1.4); // the demo calls still cost money
  expect(r.shops.map(s => s.kind)).toEqual(['customer', 'unfinished', 'test', 'demo']);
  expect(r.shops.find(s => s.id === 'demo').status).toBe('Demo');
  expect(r.totals.costPerMinute).toBeCloseTo((1 * 1.4 + 5 * 0.005 * 1.4) / 5, 3); // all shops' calls
});

test('a trial shop has no MRR yet and shows when the trial ends', () => {
  const r = buildReport({ businesses: [shop({ subscription_status: 'trial', trial_ends_at: '2026-12-10T17:00:00Z' })], calls: [], bookings: [], period: PERIOD, rates: RATES, now: NOW });
  expect(r.shops[0].mrr).toBe(0);
  expect(r.shops[0].status).toBe('Trial until Dec 10');
  expect(r.totals.trialShops).toBe(1);
});

test('periods', () => {
  const now = DateTime.fromISO('2026-11-29T14:00:00', { zone: 'America/Toronto' });
  expect(resolvePeriod('this_month', now).from.slice(0, 10)).toBe('2026-11-01');
  const last = resolvePeriod('last_month', now);
  expect(last.from.slice(0, 10)).toBe('2026-10-01');
  expect(last.to.slice(0, 10)).toBe('2026-10-31');
  expect(resolvePeriod('nonsense', now).key).toBe('this_month');
});

test('call log rows from a Vapi call and from an end-of-call report', () => {
  const api = toRow({ id: 'c1', assistantId: 'a1', startedAt: '2026-11-29T19:19:09Z', endedAt: '2026-11-29T19:22:09Z', cost: 0.51, costBreakdown: { total: 0.51 }, endedReason: 'customer-ended-call', customer: { number: '+16475551234' } }, { a1: 'biz-1' });
  expect(api).toMatchObject({ call_id: 'c1', business_id: 'biz-1', duration_seconds: 180, vapi_cost_usd: 0.51, ended_reason: 'customer-ended-call', customer_number: '+16475551234' });
  const report = toRow({ type: 'end-of-call-report', call: { id: 'c2', assistantId: 'a1' }, startedAt: '2026-11-29T19:00:00Z', endedAt: '2026-11-29T19:01:30Z', durationSeconds: 90.4, cost: 0.2 });
  expect(report).toMatchObject({ call_id: 'c2', assistant_id: 'a1', duration_seconds: 90.4, vapi_cost_usd: 0.2 });
  expect(toRow({})).toBeNull();
});

test('cost per text comes from the real texts across all shops', () => {
  const r = buildReport({
    businesses: [shop(), shop({ id: 'demo', email: 'demo@bimblyai.com' })],
    calls: [], bookings: [], period: PERIOD, rates: RATES, now: NOW,
    sms: { b1: { count: 2, costUsd: 0.04 }, demo: { count: 2, costUsd: 0.08 } },
  });
  expect(r.totals.costPerText).toBeCloseTo((0.12 * 1.4) / 4, 3);
  expect(r.totals.texts).toBe(2); // the counted shop only
});
