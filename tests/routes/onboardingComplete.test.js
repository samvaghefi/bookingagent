'use strict';

// POST /api/onboarding/complete and the prompt syncs after service changes: the AI
// receptionist's prompt is rebuilt from what's saved (rebuildAndPatchVapiPrompt),
// never from the wizard's request body.

const request = require('supertest');
const express = require('express');

let business;
let services;
let rebuild;

function buildApp() {
  jest.resetModules();
  const chain = (table) => {
    const self = {};
    ['select', 'eq', 'not', 'order', 'limit', 'delete', 'update'].forEach(m => { self[m] = () => self; });
    self.insert = rows => { services = [].concat(rows); return self; };
    self.single = () => ({ then: (res, rej) => Promise.resolve({ data: table === 'businesses' ? business : services[0] || null, error: null }).then(res, rej) });
    self.then = (res, rej) => Promise.resolve({ data: table === 'services' ? services : [], error: null }).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: chain }) }));
  jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
  jest.doMock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, calendar: jest.fn() } }));
  jest.doMock('../../server/vapiService', () => ({ rebuildAndPatchVapiPrompt: rebuild }));
  jest.doMock('../../server/authMiddleware', () => (req, res, next) => { req.business = { id: 'biz-1', name: 'Test Shop' }; next(); });
  const app = express();
  app.use(express.json());
  app.use(require('../../server/dashboardRoutes'));
  return app;
}

const flush = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
  process.env.VAPI_API_KEY = 'test-vapi';
  business = { id: 'biz-1', name: 'Test Shop', vapi_assistant_id: 'asst-1' };
  services = [{ name: 'Gel Manicure', price: 40, duration_minutes: 45 }];
  rebuild = jest.fn(async () => {});
});
afterAll(() => { delete process.env.VAPI_API_KEY; });

test('rebuilds the prompt from the saved shop and menu', async () => {
  const res = await request(buildApp()).post('/api/onboarding/complete').send({ services: [{ name: 'ignored' }] });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ success: true, receptionistUpdated: true });
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(rebuild).toHaveBeenCalledWith(business, services);
});

test('no assistant yet: nothing to update, still succeeds', async () => {
  business.vapi_assistant_id = null;
  const res = await request(buildApp()).post('/api/onboarding/complete').send({});
  expect(res.body).toEqual({ success: true, receptionistUpdated: false });
  expect(rebuild).not.toHaveBeenCalled();
});

test('Vapi error: 502 with a message the wizard can show', async () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  rebuild = jest.fn(async () => { throw new Error('Vapi 500'); });
  const res = await request(buildApp()).post('/api/onboarding/complete').send({});
  expect(res.status).toBe(502);
  expect(res.body.error).toMatch(/details are saved/);
  spy.mockRestore();
});

test('replacing the menu updates the AI prompt too', async () => {
  const res = await request(buildApp()).put('/api/services/replace').send({ services: [{ name: 'Brows', price: 15, duration_minutes: 15 }] });
  expect(res.status).toBe(200);
  await flush();
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(rebuild.mock.calls[0][1].map(s => s.name)).toEqual(['Brows']);
});

test('syncs for one shop run one at a time, the last one after the others', async () => {
  const order = [];
  let release;
  const first = new Promise(r => { release = r; });
  rebuild = jest.fn()
    .mockImplementationOnce(async () => { order.push('start 1'); await first; order.push('end 1'); })
    .mockImplementation(async () => { order.push('run 2'); });
  const app = buildApp();
  await request(app).put('/api/services/replace').send({ services: [{ name: 'A' }] }); // starts sync 1 (held)
  await flush();
  const wizard = request(app).post('/api/onboarding/complete').send({});              // queued behind it
  const done = wizard.then(r => r);
  await flush();
  expect(order).toEqual(['start 1']);
  release();
  const res = await done;
  expect(res.body.receptionistUpdated).toBe(true);
  expect(order).toEqual(['start 1', 'end 1', 'run 2']);
});
