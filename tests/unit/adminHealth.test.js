'use strict';

// Admin console: shop health warnings, call outcomes, transcripts in call_log.

const { shopAttention, buildReport } = require('../../server/adminStats');
const { classifyCall } = require('../../server/adminCalls');
const { toRow } = require('../../server/callLog');

const NOW = new Date('2026-12-01T12:00:00Z');
const daysAgo = n => new Date(NOW.getTime() - n * 86400000).toISOString();
const shop = over => ({
  id: 'b1', name: 'Real Shop', email: 'owner@shop.ca', plan: 'starter', subscription_status: 'active', is_active: true,
  twilio_phone: '+16475550000', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', created_at: '2026-10-01T00:00:00Z', admin_exclude: false, ...over,
});
const texts = list => list.map(a => `${a.level}: ${a.text}`);

describe('shopAttention', () => {
  test('a healthy shop needs nothing', () => {
    expect(shopAttention(shop({ last_seen_at: daysAgo(1) }), { week: { last7: 10, prev7: 9, everCalled: true }, serviceCount: 8, now: NOW })).toEqual([]);
  });

  test('failed payment, missing number and empty menu, most serious first', () => {
    const out = shopAttention(shop({ subscription_status: 'past_due', twilio_phone: null }), { serviceCount: 0, now: NOW });
    expect(out.map(a => a.level)).toEqual(['urgent', 'urgent', 'warn']);
    expect(texts(out).join('\n')).toMatch(/Payment failed/);
    expect(texts(out).join('\n')).toMatch(/No AI phone number/);
    expect(texts(out).join('\n')).toMatch(/No services/);
  });

  test('trial ending this week, and a trial that ended without converting', () => {
    expect(texts(shopAttention(shop({ subscription_status: 'trial', trial_ends_at: daysAgo(-3) }), { now: NOW }))).toEqual([expect.stringMatching(/^warn: Trial ends Dec 4 \(in 3 days\)/)]);
    expect(texts(shopAttention(shop({ subscription_status: 'trial', trial_ends_at: daysAgo(-1) }), { now: NOW }))[0]).toMatch(/tomorrow/);
    expect(shopAttention(shop({ subscription_status: 'trial', trial_ends_at: daysAgo(-12) }), { now: NOW })).toEqual([]);
    expect(texts(shopAttention(shop({ subscription_status: 'trial', trial_ends_at: daysAgo(2) }), { now: NOW }))[0]).toMatch(/^urgent: Trial ended/);
  });

  test('calls dropping by half or more, or stopping', () => {
    expect(texts(shopAttention(shop(), { week: { last7: 2, prev7: 10, everCalled: true }, now: NOW }))).toEqual(['warn: Calls down 80%: 2 in the last 7 days, 10 the week before.']);
    expect(shopAttention(shop(), { week: { last7: 6, prev7: 10, everCalled: true }, now: NOW })).toEqual([]);
    expect(shopAttention(shop(), { week: { last7: 1, prev7: 3, everCalled: true }, now: NOW })).toEqual([]); // too few to judge
    expect(texts(shopAttention(shop(), { week: { last7: 0, prev7: 1, everCalled: true }, now: NOW }))).toEqual(['warn: No calls in the last 7 days.']);
    expect(shopAttention(shop(), { week: {}, now: NOW })).toEqual([]); // never had a call
    expect(shopAttention(shop({ created_at: daysAgo(5) }), { week: { last7: 0, everCalled: true }, now: NOW })).toEqual([]); // too new
  });

  test('not using the dashboard for two weeks; never seen is not flagged', () => {
    expect(texts(shopAttention(shop({ last_seen_at: daysAgo(20) }), { now: NOW }))).toEqual(["warn: Hasn't opened the dashboard in 20 days."]);
    expect(shopAttention(shop({ last_seen_at: daysAgo(13) }), { now: NOW })).toEqual([]);
    expect(shopAttention(shop({ last_seen_at: null }), { now: NOW })).toEqual([]);
  });

  test('unfinished signups get a follow-up note; demo and test shops never need attention', () => {
    expect(shopAttention(shop({ is_active: false, subscription_status: 'pending', twilio_phone: null }), { now: NOW }).map(a => a.level)).toEqual(['info']);
    expect(shopAttention(shop({ admin_exclude: true, twilio_phone: null, subscription_status: 'past_due' }), { now: NOW })).toEqual([]);
    expect(shopAttention(shop({ email: 'demo@bimblyai.com', twilio_phone: null }), { now: NOW })).toEqual([]);
  });

  test('unknown service count (load failed) gives no empty-menu warning', () => {
    expect(shopAttention(shop(), { serviceCount: null, now: NOW })).toEqual([]);
  });
});

test('buildReport compares the last 7 days with the 7 before, whatever the period', () => {
  const calls = [
    ...Array.from({ length: 8 }, (_, i) => ({ call_id: `p${i}`, business_id: 'b1', started_at: daysAgo(10), duration_seconds: 60, vapi_cost_usd: 0.1 })),
    { call_id: 'l1', business_id: 'b1', started_at: daysAgo(2), duration_seconds: 60, vapi_cost_usd: 0.1 },
  ];
  const r = buildReport({
    businesses: [shop({ last_seen_at: daysAgo(1) })], calls, bookings: [], serviceCounts: { b1: 3 },
    period: { key: 'this_month', label: 'This month', from: '2026-12-01T00:00:00-05:00', to: '2026-12-31T23:59:59-05:00' }, now: NOW,
  });
  const s = r.shops[0];
  expect(s.calls).toBe(0); // none in December yet
  expect(s.callsLast7).toBe(1);
  expect(s.lastSeenAt).toBe(daysAgo(1));
  expect(texts(s.attention)).toEqual(['warn: Calls down 88%: 1 in the last 7 days, 8 the week before.']);
});

describe('classifyCall', () => {
  const call = over => ({ call_id: 'c1', duration_seconds: 120, ended_reason: 'customer-ended-call', ...over });
  test('booked wins over everything', () => {
    expect(classifyCall(call({ duration_seconds: 5 }), new Set(['c1']))).toBe('booked');
  });
  test('errors, silence, quick hang-ups, and ordinary calls without a booking', () => {
    expect(classifyCall(call({ ended_reason: 'pipeline-error-openai-llm-failed' }))).toBe('error');
    expect(classifyCall(call({ ended_reason: 'call.in-progress.error-vapifault-transport-never-connected' }))).toBe('error');
    expect(classifyCall(call({ ended_reason: 'silence-timed-out' }))).toBe('silence');
    expect(classifyCall(call({ duration_seconds: 12 }))).toBe('hung_up');
    expect(classifyCall(call())).toBe('no_booking');
    expect(classifyCall(call({ ended_reason: 'assistant-ended-call' }))).toBe('no_booking');
  });
});

describe('call_log rows keep what was said', () => {
  test('from an end-of-call report', () => {
    const row = toRow({
      type: 'end-of-call-report', call: { id: 'c9' }, startedAt: '2026-11-29T15:00:00Z', endedAt: '2026-11-29T15:02:00Z',
      artifact: { transcript: 'AI: Hi\nUser: Book a cut', recordingUrl: 'https://storage.vapi.ai/c9.wav' },
      analysis: { summary: 'Caller booked a cut.' },
    });
    expect(row).toMatchObject({ call_id: 'c9', transcript: 'AI: Hi\nUser: Book a cut', summary: 'Caller booked a cut.', recording_url: 'https://storage.vapi.ai/c9.wav' });
  });
  test('from the Vapi call API (older top-level fields), blanks become null', () => {
    const row = toRow({ id: 'c8', startedAt: '2026-11-29T15:00:00Z', transcript: 'AI: Hello', summary: '  ', recordingUrl: '' });
    expect(row).toMatchObject({ transcript: 'AI: Hello', summary: null, recording_url: null });
  });
});
