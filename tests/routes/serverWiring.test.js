'use strict';

// server/index.js only wires routers together. These checks make sure every
// route moved out of it (2026-12-04) is still mounted, in the right order.

const request = require('supertest');

let app;
beforeAll(() => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  app = require('../../server/index');
});
afterAll(() => { delete process.env.STRIPE_WEBHOOK_SECRET; });

test('health endpoints answer', async () => {
  expect((await request(app).get('/health')).body.status).toBe('ok');
  expect((await request(app).get('/')).status).toBe(200);
});

test('Vapi webhook is mounted and acknowledges unknown message types', async () => {
  const res = await request(app).post('/webhook/booking').send({ message: { type: 'status-update' } });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ received: true });
});

test('Stripe webhooks get the raw body (bad signature → 400, not a JSON parse error)', async () => {
  const res = await request(app)
    .post('/billing/webhook')
    .set('content-type', 'application/json')
    .set('stripe-signature', 't=1,v1=bad')
    .send('{"id":"evt_1"}');
  expect(res.status).toBe(400);
  const connect = await request(app)
    .post('/billing/connect-webhook')
    .set('content-type', 'application/json')
    .set('stripe-signature', 't=1,v1=bad')
    .send('{"id":"evt_1"}');
  expect(connect.status).toBe(400);
});

test('signup, billing, deposit, queue and calendar callback routes are mounted', async () => {
  expect((await request(app).get('/signup')).status).toBe(302);
  expect((await request(app).get('/billing/cancel')).status).toBe(200);
  expect((await request(app).get('/deposit/success')).status).toBe(200);
  expect((await request(app).get('/auth/google/callback?state=x')).status).toBe(400);
  // an unknown token gets the route's own answer, not Express's "Cannot GET"
  const line = await request(app).get('/line/not-a-real-token');
  expect(line.text).not.toMatch(/Cannot GET/);
});

test('x-admin-key operations refuse a missing key', async () => {
  expect((await request(app).get('/admin/vapi-template')).status).toBe(403);
  expect((await request(app).post('/admin/test-provisioning').send({})).status).toBe(403);
});
