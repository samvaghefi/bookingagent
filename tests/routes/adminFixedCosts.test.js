'use strict';

// /admin/api/fixed-costs: admin only, JSON only, validated, 404 for unknown ids.

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const CHANGED = '2026-11-29T10:00:00.000Z';
const ID = '11111111-2222-4333-8444-555555555555';
const account = { id: 'adm-1', email: 'hello@bimblyai.com', password_changed_at: CHANGED };
let rows;
let writes;

function buildApp() {
  jest.resetModules();
  writes = [];
  const chain = table => {
    const ops = [];
    const self = {};
    ['select', 'eq', 'order', 'insert', 'update', 'delete'].forEach(m => { self[m] = (...a) => { ops.push([m, ...a]); return self; }; });
    const result = () => {
      if (table === 'admin_accounts') return { data: account, error: null };
      const id = (ops.find(o => o[0] === 'eq' && o[1] === 'id') || [])[2];
      const ins = ops.find(o => o[0] === 'insert');
      const upd = ops.find(o => o[0] === 'update');
      const del = ops.find(o => o[0] === 'delete');
      if (ins) { const row = { id: ID, ...ins[1] }; writes.push(['insert', row]); rows.push(row); return { data: row, error: null }; }
      if (upd) { const row = rows.find(r => r.id === id); if (!row) return { data: null, error: null }; Object.assign(row, upd[1]); writes.push(['update', id]); return { data: row, error: null }; }
      if (del) { const row = rows.find(r => r.id === id); if (!row) return { data: null, error: null }; rows = rows.filter(r => r.id !== id); writes.push(['delete', id]); return { data: row, error: null }; }
      return { data: rows, error: null };
    };
    self.single = async () => result();
    self.maybeSingle = async () => result();
    self.then = (res, rej) => Promise.resolve(result()).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: chain }) }));
  jest.doMock('../../server/adminData', () => ({ loadReport: jest.fn() }));
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(require('../../server/adminRoutes'));
  return app;
}
const cookie = () => `bimbly_admin=${jwt.sign({ purpose: 'admin', adminId: 'adm-1', pwv: String(new Date(CHANGED).getTime()) }, process.env.JWT_SECRET)}`;

beforeEach(() => {
  rows = [];
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('admin only', async () => {
  const app = buildApp();
  expect((await request(app).get('/admin/api/fixed-costs')).status).toBe(401);
  expect((await request(app).post('/admin/api/fixed-costs').send({ name: 'Render', amount: 25 })).status).toBe(401);
  expect((await request(app).delete(`/admin/api/fixed-costs/${ID}`)).status).toBe(401);
  expect(writes).toEqual([]);
});

test('add, list, edit, remove', async () => {
  const app = buildApp();
  const add = await request(app).post('/admin/api/fixed-costs').set('Cookie', cookie()).send({ name: 'Render', amount: '25', currency: 'USD', startedOn: '2026-11-01' });
  expect(add.status).toBe(201);
  expect(add.body.cost).toMatchObject({ id: ID, name: 'Render', amount: 25, currency: 'USD', startedOn: '2026-11-01', endedOn: null });

  const list = await request(app).get('/admin/api/fixed-costs').set('Cookie', cookie());
  expect(list.body.costs.map(c => c.name)).toEqual(['Render']);

  const edit = await request(app).put(`/admin/api/fixed-costs/${ID}`).set('Cookie', cookie()).send({ name: 'Render', amount: 19, currency: 'USD', startedOn: '2026-11-01', endedOn: '2026-12-31' });
  expect(edit.status).toBe(200);
  expect(edit.body.cost).toMatchObject({ amount: 19, endedOn: '2026-12-31' });

  expect((await request(app).delete(`/admin/api/fixed-costs/${ID}`).set('Cookie', cookie())).body).toEqual({ success: true });
  expect(writes.map(w => w[0])).toEqual(['insert', 'update', 'delete']);
});

test('bad input is a 400 naming the field; nothing is written', async () => {
  const res = await request(buildApp()).post('/admin/api/fixed-costs').set('Cookie', cookie()).send({ name: 'Render', amount: -5 });
  expect(res.status).toBe(400);
  expect(res.body.field).toBe('amount');
  expect(writes).toEqual([]);
});

test('form posts (not JSON) are refused', async () => {
  const res = await request(buildApp()).post('/admin/api/fixed-costs').set('Cookie', cookie()).type('form').send({ name: 'Render', amount: 25 });
  expect(res.status).toBe(415);
  expect(writes).toEqual([]);
});

test('unknown or malformed ids are 404', async () => {
  const app = buildApp();
  expect((await request(app).put(`/admin/api/fixed-costs/${ID}`).set('Cookie', cookie()).send({ name: 'X', amount: 1 })).status).toBe(404);
  expect((await request(app).delete('/admin/api/fixed-costs/not-a-uuid').set('Cookie', cookie())).status).toBe(404);
  expect((await request(app).delete(`/admin/api/fixed-costs/${ID}`).set('Cookie', cookie())).status).toBe(404);
});
