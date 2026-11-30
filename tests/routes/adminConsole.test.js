'use strict';

// /admin sign-in and access: only admin_accounts, never shop sessions.

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const CHANGED = '2026-11-29T10:00:00.000Z';
let account;
let report;

function buildApp() {
  jest.resetModules();
  const chain = () => {
    const self = {};
    ['select', 'eq', 'update'].forEach(m => { self[m] = () => self; });
    self.maybeSingle = async () => ({ data: account, error: null });
    self.then = (res, rej) => Promise.resolve({ data: null, error: null }).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: chain }) }));
  jest.doMock('../../server/adminData', () => ({ loadReport: jest.fn(async period => ({ ...report, period })) }));
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(require('../../server/adminRoutes'));
  return app;
}

beforeAll(() => {
  account = { id: 'adm-1', email: 'hello@bimblyai.com', password_hash: bcrypt.hashSync('Right$Pass1', 4), password_changed_at: CHANGED };
});
beforeEach(() => {
  report = { totals: { revenue: 1 } };
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const sessionCookie = (over = {}) => `bimbly_admin=${jwt.sign({ purpose: 'admin', adminId: 'adm-1', pwv: String(new Date(CHANGED).getTime()), ...over }, process.env.JWT_SECRET)}`;

test('the console and its data need an admin session', async () => {
  const app = buildApp();
  const page = await request(app).get('/admin');
  expect(page.status).toBe(302);
  expect(page.headers.location).toBe('/admin/login');
  expect((await request(app).get('/admin/api/report')).status).toBe(401);
});

test('a shop owner\'s dashboard session is not an admin session', async () => {
  const app = buildApp();
  const shopToken = jwt.sign({ businessId: 'b1', email: 'hello@bimblyai.com' }, process.env.JWT_SECRET);
  expect((await request(app).get('/admin/api/report').set('Cookie', `bimbly_admin=${shopToken}`)).status).toBe(401);
});

test('wrong password: 401 with a message, no cookie', async () => {
  const res = await request(buildApp()).post('/admin/login').type('form').send({ email: 'hello@bimblyai.com', password: 'nope' });
  expect(res.status).toBe(401);
  expect(res.text).toMatch(/don’t match/);
  expect(res.headers['set-cookie']).toBeUndefined();
});

test('right password: httpOnly cookie scoped to /admin, then the data loads', async () => {
  const app = buildApp();
  const res = await request(app).post('/admin/login').type('form').send({ email: ' Hello@BimblyAI.com ', password: 'Right$Pass1' });
  expect(res.status).toBe(303);
  expect(res.headers.location).toBe('/admin');
  const cookie = res.headers['set-cookie'][0];
  expect(cookie).toMatch(/bimbly_admin=/);
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/Path=\/admin/);
  expect(cookie).toMatch(/SameSite=Strict/);
  const data = await request(app).get('/admin/api/report?period=last_month').set('Cookie', cookie.split(';')[0]);
  expect(data.status).toBe(200);
  expect(data.body).toEqual({ totals: { revenue: 1 }, period: 'last_month' });
});

test('a password change signs old sessions out', async () => {
  const app = buildApp();
  expect((await request(app).get('/admin/api/report').set('Cookie', sessionCookie())).status).toBe(200);
  expect((await request(app).get('/admin/api/report').set('Cookie', sessionCookie({ pwv: '123' }))).status).toBe(401);
});

test('the page escapes the admin email', async () => {
  account = { ...account, email: 'x<script>@b.com' };
  const res = await request(buildApp()).get('/admin').set('Cookie', sessionCookie());
  expect(res.status).toBe(200);
  expect(res.text).not.toContain('x<script>@b.com');
  expect(res.text).toContain('x&lt;script&gt;@b.com');
  // The logo goes to the console's own home, not the website
  expect(res.text).toMatch(/<a class="auth-logo" href="\/admin"/);
  expect(res.text).not.toContain('href="https://bimblyai.com"');
  account = { ...account, email: 'hello@bimblyai.com' };
});
