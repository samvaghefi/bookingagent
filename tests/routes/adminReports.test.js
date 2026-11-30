'use strict';

// Admin console → Market research: report list, report view, research report trigger.

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const CHANGED = '2026-11-29T10:00:00.000Z';
const ID = '11111111-2222-4333-8444-555555555555';
const account = { id: 'adm-1', email: 'hello@bimblyai.com', password_changed_at: CHANGED };
let rows;
let calls;
let generate;

function buildApp() {
  jest.resetModules();
  calls = [];
  const chain = table => {
    const ops = [];
    const self = {};
    ['select', 'eq', 'update', 'not', 'order', 'limit', 'is'].forEach(m => {
      self[m] = (...args) => { ops.push([m, ...args]); return self; };
    });
    const result = () => {
      calls.push({ table, ops });
      if (table === 'admin_accounts') return { data: account, error: null };
      if (ops.some(o => o[0] === 'select' && o[2] && o[2].head)) return { count: 7, error: null };
      const id = ops.find(o => o[0] === 'eq' && o[1] === 'id');
      if (id) return { data: rows.find(r => r.id === id[2]) || null, error: null };
      const type = ops.find(o => o[0] === 'eq' && o[1] === 'report_type');
      return { data: rows.filter(r => r.report_html && (!type || r.report_type === type[2])), error: null };
    };
    self.maybeSingle = async () => result();
    self.then = (res, rej) => Promise.resolve(result()).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: chain }) }));
  jest.doMock('../../server/adminData', () => ({ loadReport: jest.fn() }));
  jest.doMock('../../competitor-monitor/researchReport', () => ({ generateResearchReport: generate }));
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(require('../../server/adminRoutes'));
  return app;
}

const cookie = () => `bimbly_admin=${jwt.sign({ purpose: 'admin', adminId: 'adm-1', pwv: String(new Date(CHANGED).getTime()) }, process.env.JWT_SECRET)}`;

beforeEach(() => {
  rows = [
    { id: ID, run_date: '2026-11-29', report_type: 'daily', changes_detected: 3, urgent_flag: 'Fresha cut prices', email_sent: true, report_summary: 'Fresha: pricing change', report_html: '<html><body><script>alert(1)</script>Daily</body></html>' },
    { id: '22222222-2222-4333-8444-555555555555', run_date: '2026-11-20', report_type: 'research', changes_detected: 12, email_sent: true, report_summary: 'Research report', report_html: '<html>Research</html>' },
  ];
  generate = jest.fn(() => new Promise(() => {})); // never finishes during the test
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('reports need an admin session', async () => {
  const app = buildApp();
  expect((await request(app).get('/admin/api/reports')).status).toBe(401);
  const page = await request(app).get(`/admin/reports/${ID}`);
  expect(page.status).toBe(302);
  expect((await request(app).post('/admin/api/research-report')).status).toBe(401);
  expect(generate).not.toHaveBeenCalled();
});

test('lists saved reports of both kinds without their HTML, plus the quiet-day count', async () => {
  const res = await request(buildApp()).get('/admin/api/reports').set('Cookie', cookie());
  expect(res.status).toBe(200);
  expect(res.body.reports.map(r => r.type)).toEqual(['daily', 'research']);
  expect(res.body.reports[0]).toMatchObject({ id: ID, date: '2026-11-29', changes: 3, urgent: 'Fresha cut prices', emailed: true });
  expect(JSON.stringify(res.body)).not.toContain('<html');
  expect(res.body.quietDays).toBe(7);
  const list = calls.find(c => c.table === 'competitor_report_log' && c.ops.some(o => o[0] === 'not'));
  expect(list.ops).toContainEqual(['not', 'report_html', 'is', null]);
});

test('filters by type; an unknown type means all', async () => {
  const app = buildApp();
  const res = await request(app).get('/admin/api/reports?type=research').set('Cookie', cookie());
  expect(res.body.reports.map(r => r.type)).toEqual(['research']);
  const all = await request(app).get('/admin/api/reports?type=bogus').set('Cookie', cookie());
  expect(all.body.reports).toHaveLength(2);
});

test('a report is served sandboxed, with no scripts allowed', async () => {
  const res = await request(buildApp()).get(`/admin/reports/${ID}`).set('Cookie', cookie());
  expect(res.status).toBe(200);
  expect(res.text).toContain('Daily');
  const csp = res.headers['content-security-policy'];
  expect(csp).toMatch(/^sandbox /);
  expect(csp).not.toMatch(/allow-scripts|allow-same-origin/);
  expect(csp).toMatch(/default-src 'none'/);
  expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(res.headers['cache-control']).toBe('no-store');
});

test('unknown or malformed report ids are 404', async () => {
  const app = buildApp();
  expect((await request(app).get('/admin/reports/33333333-2222-4333-8444-555555555555').set('Cookie', cookie())).status).toBe(404);
  expect((await request(app).get('/admin/reports/not-a-uuid').set('Cookie', cookie())).status).toBe(404);
});

test('starts one research report at a time', async () => {
  const app = buildApp();
  const first = await request(app).post('/admin/api/research-report').set('Cookie', cookie());
  expect(first.status).toBe(202);
  expect(first.body.status).toBe('started');
  await new Promise(r => setImmediate(r));
  expect(generate).toHaveBeenCalledTimes(1);
  const second = await request(app).post('/admin/api/research-report').set('Cookie', cookie());
  expect(second.status).toBe(409);
  const list = await request(app).get('/admin/api/reports').set('Cookie', cookie());
  expect(list.body.researchRunning).toEqual({ startedAt: first.body.startedAt });
  expect(generate).toHaveBeenCalledTimes(1);
});

test('pricing comparisons: listed by type, started one at a time, failures shown', async () => {
  rows.push({ id: '33333333-2222-4333-8444-555555555555', run_date: '2026-11-30', report_type: 'pricing', changes_detected: 14, email_sent: false, report_summary: 'Pricing comparison', report_html: '<html>Pricing</html>' });
  let fail;
  const pricing = jest.fn(() => new Promise((_, reject) => { fail = reject; }));
  jest.doMock('../../competitor-monitor/pricingReport', () => ({ generatePricingReport: pricing }));
  const app = buildApp();
  jest.doMock('../../competitor-monitor/pricingReport', () => ({ generatePricingReport: pricing }));
  const list = await request(app).get('/admin/api/reports?type=pricing').set('Cookie', cookie());
  expect(list.body.reports.map(r => r.type)).toEqual(['pricing']);

  const first = await request(app).post('/admin/api/pricing-report').set('Cookie', cookie());
  expect(first.status).toBe(202);
  await new Promise(r => setImmediate(r));
  expect(pricing).toHaveBeenCalledTimes(1);
  expect((await request(app).post('/admin/api/pricing-report').set('Cookie', cookie())).status).toBe(409);
  expect(generate).not.toHaveBeenCalled(); // the research report is separate

  fail(new Error('no competitor could be researched'));
  await new Promise(r => setTimeout(r, 10));
  const after = await request(app).get('/admin/api/reports').set('Cookie', cookie());
  expect(after.body.jobs.pricing).toMatchObject({ startedAt: null, lastError: { message: 'no competitor could be researched' } });
  expect(after.body.jobs.research).toEqual({ startedAt: null, lastError: null });
});
