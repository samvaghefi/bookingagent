'use strict';

// Admin console → Calls tab endpoints, and dashboard activity (last_seen_at).

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const CHANGED = '2026-11-29T10:00:00.000Z';
const account = { id: 'adm-1', email: 'hello@bimblyai.com', password_changed_at: CHANGED };
const businesses = [
  { id: 'b1', name: 'Real Shop', email: 'owner@shop.ca', is_active: true, subscription_status: 'active', admin_exclude: false },
  { id: 'b2', name: 'Framar Salon', email: 'demo@bimblyai.com', is_active: true, subscription_status: 'active', admin_exclude: false },
];
let callRows;
let bookings;

function buildApp() {
  jest.resetModules();
  const chain = table => {
    const ops = [];
    const self = {};
    ['select', 'eq', 'gte', 'lte', 'order', 'limit', 'in', 'update'].forEach(m => { self[m] = (...a) => { ops.push([m, ...a]); return self; }; });
    const result = () => {
      if (table === 'admin_accounts') return { data: account, error: null };
      if (table === 'businesses') return { data: businesses, error: null };
      if (table === 'bookings') {
        const ids = (ops.find(o => o[0] === 'in') || [])[2] || [];
        return { data: bookings.filter(b => ids.includes(b.vapi_call_id)), error: null };
      }
      const id = ops.find(o => o[0] === 'eq' && o[1] === 'call_id');
      if (id) return { data: callRows.find(c => c.call_id === id[2]) || null, error: null };
      return { data: callRows.map(({ transcript, recording_url, ...rest }) => rest), error: null };
    };
    self.maybeSingle = async () => result();
    self.then = (res, rej) => Promise.resolve(result()).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: chain }) }));
  jest.doMock('../../server/adminData', () => ({ loadReport: jest.fn() }));
  jest.doMock('../../server/callLog', () => ({ syncFromVapi: jest.fn(async () => 0) }));
  const app = express();
  app.use(cookieParser());
  app.use(require('../../server/adminRoutes'));
  return app;
}
const cookie = () => `bimbly_admin=${jwt.sign({ purpose: 'admin', adminId: 'adm-1', pwv: String(new Date(CHANGED).getTime()) }, process.env.JWT_SECRET)}`;

beforeEach(() => {
  callRows = [
    { call_id: 'call-aaa1', business_id: 'b1', customer_number: '+16475551111', started_at: '2026-11-29T15:00:00Z', duration_seconds: 140.4, ended_reason: 'customer-ended-call', summary: 'Booked a fade.', caller_opening: 'Hi, booking for Sam', transcript: 'AI: Hi\nUser: fade please', recording_url: 'https://storage.vapi.ai/a.wav' },
    { call_id: 'call-bbb2', business_id: 'b2', customer_number: '+16475552222', started_at: '2026-11-29T14:00:00Z', duration_seconds: 8, ended_reason: 'customer-ended-call', summary: null, transcript: null, recording_url: 'https://evil.example/x.wav' },
    { call_id: 'call-ccc3', business_id: 'b1', customer_number: null, started_at: '2026-11-29T13:00:00Z', duration_seconds: 60, ended_reason: 'pipeline-error-openai-llm-failed', summary: null, transcript: null, recording_url: null },
  ];
  bookings = [{ id: 'k1', vapi_call_id: 'call-aaa1', customer_name: 'Sam', service_ids: ['Fade', 'Beard Trim'], appointment_date: '2026-12-02', appointment_time: '10:00:00', status: 'confirmed' }];
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('calls need an admin session', async () => {
  const app = buildApp();
  expect((await request(app).get('/admin/api/calls')).status).toBe(401);
  expect((await request(app).get('/admin/api/calls/call-aaa1')).status).toBe(401);
});

test('lists calls with how they ended, the shop, and outcome counts; no transcripts in the list', async () => {
  const res = await request(buildApp()).get('/admin/api/calls?period=last_30').set('Cookie', cookie());
  expect(res.status).toBe(200);
  expect(res.body.period.key).toBe('last_30');
  expect(res.body.calls.map(c => [c.id, c.outcome, c.shop.name, c.shop.kind])).toEqual([
    ['call-aaa1', 'booked', 'Real Shop', 'customer'],
    ['call-bbb2', 'hung_up', 'Framar Salon', 'demo'],
    ['call-ccc3', 'error', 'Real Shop', 'customer'],
  ]);
  expect(res.body.calls[0].seconds).toBe(140);
  expect(res.body.calls[0].opening).toBe('Hi, booking for Sam');
  expect(res.body.counts).toEqual({ booked: 1, no_booking: 0, hung_up: 1, silence: 0, error: 1 });
  expect(JSON.stringify(res.body)).not.toContain('fade please');
});

test('one call: transcript, summary, booking, and only Vapi-hosted recordings', async () => {
  const app = buildApp();
  const a = await request(app).get('/admin/api/calls/call-aaa1').set('Cookie', cookie());
  expect(a.status).toBe(200);
  expect(a.body).toMatchObject({
    outcome: 'booked', transcript: 'AI: Hi\nUser: fade please', summary: 'Booked a fade.', recordingUrl: 'https://storage.vapi.ai/a.wav',
    booking: { customer: 'Sam', service: 'Fade + Beard Trim', date: '2026-12-02' },
  });
  const b = await request(app).get('/admin/api/calls/call-bbb2').set('Cookie', cookie());
  expect(b.body.recordingUrl).toBeNull();
  expect(b.body.booking).toBeNull();
  expect((await request(app).get('/admin/api/calls/nope-000').set('Cookie', cookie())).status).toBe(404);
  expect((await request(app).get('/admin/api/calls/' + encodeURIComponent('a b')).set('Cookie', cookie())).status).toBe(404);
});

describe('dashboard activity', () => {
  test('writes last_seen_at at most once an hour per shop', async () => {
    jest.resetModules();
    const updates = [];
    jest.doMock('@supabase/supabase-js', () => ({
      createClient: () => ({ from: () => ({ update: v => ({ eq: (k, id) => { updates.push([id, v.last_seen_at]); return Promise.resolve({ error: null }); } }) }) }),
    }));
    const { touchLastSeen } = require('../../server/authMiddleware');
    const t = Date.parse('2026-12-01T12:00:00Z');
    expect(touchLastSeen('b1', t)).toBe(true);
    expect(touchLastSeen('b1', t + 30 * 60000)).toBe(false);
    expect(touchLastSeen('b2', t + 30 * 60000)).toBe(true);
    expect(touchLastSeen('b1', t + 61 * 60000)).toBe(true);
    await new Promise(r => setImmediate(r));
    expect(updates).toEqual([['b1', '2026-12-01T12:00:00.000Z'], ['b2', '2026-12-01T12:30:00.000Z'], ['b1', '2026-12-01T13:01:00.000Z']]);
  });
});
