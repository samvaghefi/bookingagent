'use strict';

// Team member sessions: authMiddleware, POST /auth/login for staff, and the owner's
// /api/team/logins routes.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

let db; // { businesses: [], staff_accounts: [] }
let writes;

function fakeSupabase() {
  const chain = table => {
    const filters = [];
    let op = 'select', values = null;
    const self = {};
    const rows = () => (db[table] || []).filter(r => filters.every(([c, v, k]) => k === 'in' ? v.includes(r[c]) : r[c] === v));
    ['select', 'order', 'limit'].forEach(m => { self[m] = () => self; });
    self.eq = (c, v) => { filters.push([c, v]); return self; };
    self.in = (c, v) => { filters.push([c, v, 'in']); return self; };
    self.update = v => { op = 'update'; values = v; return self; };
    self.insert = v => { op = 'insert'; values = v; return self; };
    self.delete = () => { op = 'delete'; return self; };
    const run = () => {
      if (op === 'insert') {
        const row = { id: `new-${(db[table] || []).length}`, created_at: 'now', password_changed_at: new Date().toISOString(), ...values };
        (db[table] = db[table] || []).push(row); writes.push({ table, op, values });
        return [row];
      }
      const hit = rows();
      if (op === 'update') { hit.forEach(r => Object.assign(r, values)); writes.push({ table, op, values }); }
      if (op === 'delete') { db[table] = db[table].filter(r => !hit.includes(r)); writes.push({ table, op }); }
      return hit;
    };
    self.single = () => { const r = run(); return Promise.resolve(r.length ? { data: { ...r[0] }, error: null } : { data: null, error: { message: 'none' } }); };
    self.maybeSingle = () => { const r = run(); return Promise.resolve({ data: r[0] ? { ...r[0] } : null, error: null }); };
    self.then = (res, rej) => Promise.resolve({ data: run(), error: null }).then(res, rej);
    return self;
  };
  return { from: chain };
}

function buildApp() {
  jest.resetModules();
  writes = [];
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => fakeSupabase() }));
  jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
  jest.doMock('../../server/vapiService', () => ({ rebuildAndPatchVapiPrompt: jest.fn() }));
  const app = express();
  app.use(express.json());
  const auth = require('../../server/authMiddleware');
  app.use(auth);
  app.get('/api/bookings', (req, res) => res.json({ ok: true, staff: req.staff || null }));
  app.get('/api/billing', (req, res) => res.json({ ok: true }));
  return app;
}

const PW_TIME = '2026-11-28T10:00:00.000Z';
beforeEach(() => {
  db = {
    businesses: [
      { id: 'biz-1', name: 'Framar Salon', email: 'owner@framar.test', plan: 'pro', team_members: [{ name: 'Owner' }, { name: 'Priya Shah', role: 'Senior Stylist' }, { name: 'Jason Lee' }] },
      { id: 'biz-solo', name: 'Solo Shop', email: 'solo@x.test', plan: 'solo', team_members: [{ name: 'Solo' }] },
    ],
    staff_accounts: [
      { id: 'st-1', business_id: 'biz-1', member_name: 'Priya Shah', email: 'priya@framar.test', password_hash: bcrypt.hashSync('Secret#123', 4), password_changed_at: PW_TIME },
      { id: 'st-solo', business_id: 'biz-solo', member_name: 'Helper', email: 'helper@x.test', password_hash: bcrypt.hashSync('Secret#123', 4), password_changed_at: PW_TIME },
    ],
  };
});

const staffJwt = (over = {}) => jwt.sign({ businessId: 'biz-1', staffId: 'st-1', role: 'staff', pwv: new Date(PW_TIME).getTime(), ...over }, process.env.JWT_SECRET);
const ownerJwt = () => jwt.sign({ businessId: 'biz-1', email: 'owner@framar.test' }, process.env.JWT_SECRET);

describe('authMiddleware with a team member session', () => {
  test('allowed route passes with req.staff set', async () => {
    const res = await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${staffJwt()}`);
    expect(res.status).toBe(200);
    expect(res.body.staff).toEqual({ id: 'st-1', name: 'Priya Shah', email: 'priya@framar.test' });
  });
  test('owner-only route → 403', async () => {
    const res = await request(buildApp()).get('/api/billing').set('Authorization', `Bearer ${staffJwt()}`);
    expect(res.status).toBe(403);
  });
  test('owner session still reaches everything', async () => {
    const res = await request(buildApp()).get('/api/billing').set('Authorization', `Bearer ${ownerJwt()}`);
    expect(res.status).toBe(200);
  });
  test('password changed since sign-in → 401', async () => {
    db.staff_accounts[0].password_changed_at = '2026-11-29T00:00:00.000Z';
    expect((await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${staffJwt()}`)).status).toBe(401);
  });
  test('sign-in removed → 401', async () => {
    db.staff_accounts = [];
    expect((await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${staffJwt()}`)).status).toBe(401);
  });
  test('token for another shop than the sign-in belongs to → 401', async () => {
    expect((await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${staffJwt({ businessId: 'biz-solo' })}`)).status).toBe(401);
  });
  test('shop on Solo → 401', async () => {
    db.businesses[0].plan = 'solo';
    expect((await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${staffJwt()}`)).status).toBe(401);
  });
  test('one-time tokens (calendar connect) are not sessions', async () => {
    const t = jwt.sign({ businessId: 'biz-1', purpose: 'calendar-connect' }, process.env.JWT_SECRET);
    expect((await request(buildApp()).get('/api/bookings').set('Authorization', `Bearer ${t}`)).status).toBe(401);
  });
});

describe('POST /auth/login for team members', () => {
  const loginApp = () => {
    jest.resetModules();
    writes = [];
    jest.doMock('@supabase/supabase-js', () => ({ createClient: () => fakeSupabase() }));
    jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
    const app = express();
    app.use(express.json());
    app.use(require('../../server/authRoutes'));
    return app;
  };
  test('right password → staff token', async () => {
    const res = await request(loginApp()).post('/auth/login').send({ email: 'Priya@Framar.test', password: 'Secret#123' });
    expect(res.status).toBe(200);
    const t = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(t).toMatchObject({ businessId: 'biz-1', staffId: 'st-1', role: 'staff' });
    expect(writes.some(w => w.table === 'staff_accounts' && w.values.last_login_at)).toBe(true);
  });
  test('wrong password or unknown email → same 401', async () => {
    const a = await request(loginApp()).post('/auth/login').send({ email: 'priya@framar.test', password: 'nope' });
    const b = await request(loginApp()).post('/auth/login').send({ email: 'nobody@x.test', password: 'Secret#123' });
    expect(a.status).toBe(401); expect(b.status).toBe(401);
    expect(a.body.error).toBe(b.body.error);
  });
  test('shop on Solo → 403 with a reason', async () => {
    const res = await request(loginApp()).post('/auth/login').send({ email: 'helper@x.test', password: 'Secret#123' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Starter and Pro/);
  });
});

describe('owner manages sign-ins: /api/team/logins', () => {
  const ownerApp = () => {
    jest.resetModules();
    writes = [];
    jest.doMock('@supabase/supabase-js', () => ({ createClient: () => fakeSupabase() }));
    jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
    jest.doMock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, calendar: jest.fn() } }));
    jest.doMock('../../server/vapiService', () => ({ rebuildAndPatchVapiPrompt: jest.fn() }));
    const app = express();
    app.use(express.json());
    app.use(require('../../server/dashboardRoutes'));
    return app;
  };
  const as = (r, t = ownerJwt()) => r.set('Authorization', `Bearer ${t}`);

  test('list', async () => {
    const res = await as(request(ownerApp()).get('/api/team/logins'));
    expect(res.status).toBe(200);
    expect(res.body.allowed).toBe(true);
    expect(res.body.logins).toEqual([expect.objectContaining({ member_name: 'Priya Shah', email: 'priya@framar.test' })]);
    expect(res.body.logins[0].password_hash).toBeUndefined();
  });
  test('give a sign-in: email stored lowercase, password hashed', async () => {
    const res = await as(request(ownerApp()).put('/api/team/logins').send({ memberName: 'jason lee', email: 'Jason@Framar.test', password: 'Another#456' }));
    expect(res.status).toBe(200);
    const row = db.staff_accounts.find(a => a.member_name === 'Jason Lee');
    expect(row.email).toBe('jason@framar.test');
    expect(bcrypt.compareSync('Another#456', row.password_hash)).toBe(true);
  });
  test('new sign-in needs a password that meets the rules', async () => {
    const app = ownerApp();
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'j@x.test' }))).status).toBe(400);
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'j@x.test', password: 'short' }))).status).toBe(400);
  });
  test('change password bumps password_changed_at (signs them out); blank keeps it', async () => {
    const app = ownerApp();
    await as(request(app).put('/api/team/logins').send({ memberName: 'Priya Shah', email: 'priya@framar.test' }));
    expect(db.staff_accounts[0].password_changed_at).toBe(PW_TIME);
    await as(request(app).put('/api/team/logins').send({ memberName: 'Priya Shah', email: 'priya@framar.test', password: 'Changed#789' }));
    expect(db.staff_accounts[0].password_changed_at).not.toBe(PW_TIME);
  });
  test("not on the team, the owner's own row, an owner's email, another member's email", async () => {
    const app = ownerApp();
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Stranger', email: 's@x.test', password: 'Secret#123' }))).status).toBe(400);
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Owner', email: 'o2@x.test', password: 'Secret#123' }))).status).toBe(400);
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'solo@x.test', password: 'Secret#123' }))).status).toBe(409);
    expect((await as(request(app).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'priya@framar.test', password: 'Secret#123' }))).status).toBe(409);
  });
  test('Solo shop cannot give sign-ins', async () => {
    const t = jwt.sign({ businessId: 'biz-solo', email: 'solo@x.test' }, process.env.JWT_SECRET);
    expect((await as(request(ownerApp()).put('/api/team/logins').send({ memberName: 'X', email: 'x@x.test', password: 'Secret#123' }), t)).status).toBe(403);
  });
  test('remove a sign-in; not another shop’s', async () => {
    const app = ownerApp();
    expect((await as(request(app).delete('/api/team/logins/st-solo'))).status).toBe(404);
    expect((await as(request(app).delete('/api/team/logins/st-1'))).status).toBe(200);
    expect(db.staff_accounts.find(a => a.id === 'st-1')).toBeUndefined();
  });
  test('a team member cannot manage sign-ins', async () => {
    expect((await as(request(ownerApp()).get('/api/team/logins'), staffJwt())).status).toBe(403);
  });
  test('saving the team without someone removes their sign-in', async () => {
    const res = await as(request(ownerApp()).put('/api/business').send({ team_members: [{ name: 'Owner' }, { name: 'Jason Lee' }] }));
    expect(res.status).toBe(200);
    expect(db.staff_accounts.find(a => a.id === 'st-1')).toBeUndefined();
    expect(db.staff_accounts.find(a => a.id === 'st-solo')).toBeDefined();
  });
  test('GET /api/business tells the dashboard who is signed in, without billing fields for staff', async () => {
    const app = ownerApp();
    const staff = await as(request(app).get('/api/business'), staffJwt());
    expect(staff.body.business.viewer).toEqual({ role: 'staff', name: 'Priya Shah', email: 'priya@framar.test' });
    expect(staff.body.business.email).toBeUndefined();
    const owner = await as(request(app).get('/api/business'));
    expect(owner.body.business.viewer.role).toBe('owner');
  });
});

// ── Invites (2026-11-30) ──────────────────────────────────────────────────────
describe('team member invites', () => {
  let send;
  const appWith = (routes, { sendImpl } = {}) => {
    jest.resetModules();
    writes = [];
    send = jest.fn(sendImpl || (() => Promise.resolve()));
    jest.doMock('@supabase/supabase-js', () => ({ createClient: () => fakeSupabase() }));
    jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send }));
    jest.doMock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, calendar: jest.fn() } }));
    jest.doMock('../../server/vapiService', () => ({ rebuildAndPatchVapiPrompt: jest.fn() }));
    const app = express();
    app.use(express.json());
    app.use(require(routes));
    return app;
  };
  const ownerApp = opts => appWith('../../server/dashboardRoutes', opts);
  const authApp = opts => appWith('../../server/authRoutes', opts);
  const as = (r, t = ownerJwt()) => r.set('Authorization', `Bearer ${t}`);
  const linkToken = text => decodeURIComponent(text.match(/set-password\?token=([^\s"&<]+)/)[1]);

  test('invite instead of a password: saved without one, email sent from the shop', async () => {
    const res = await as(request(ownerApp()).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'jason@framar.test', invite: true }));
    expect(res.status).toBe(200);
    expect(res.body.inviteSent).toBe(true);
    expect(res.body.login).toMatchObject({ has_password: false });
    const row = db.staff_accounts.find(a => a.member_name === 'Jason Lee');
    expect(row.password_hash).toBeUndefined();
    expect(row.invite_sent_at).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
    const msg = send.mock.calls[0][0];
    expect(msg).toMatchObject({ to: 'jason@framar.test', from: { email: 'hello@bimblyai.com', name: 'Framar Salon via Bimbly' }, replyTo: 'owner@framar.test' });
    expect(msg.subject).toMatch(/invited you/);
    expect(msg.text).toMatch(/Set your password/);
    expect(msg.text).toMatch(/Username: jason@framar.test/);
    const t = jwt.verify(linkToken(msg.text), process.env.JWT_SECRET);
    expect(t).toMatchObject({ purpose: 'staff-password', kind: 'invite', email: 'jason@framar.test' });
  });

  test('no password and no invite → 400', async () => {
    const res = await as(request(ownerApp()).put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'j@x.test' }));
    expect(res.status).toBe(400);
  });

  test('email failure still saves the sign-in and tells the owner', async () => {
    const res = await as(request(ownerApp({ sendImpl: () => Promise.reject(new Error('sendgrid down')) }))
      .put('/api/team/logins').send({ memberName: 'Jason Lee', email: 'jason@framar.test', invite: true }));
    expect(res.status).toBe(200);
    expect(res.body.inviteSent).toBe(false);
    expect(res.body.inviteError).toMatch(/could not send/);
    expect(db.staff_accounts.find(a => a.member_name === 'Jason Lee')).toBeDefined();
  });

  test('resend to someone with a password: welcome email, current password still works; cooldown; other shop 404', async () => {
    const app = ownerApp();
    const res = await as(request(app).post('/api/team/logins/st-1/invite'));
    expect(res.status).toBe(200);
    const msg = send.mock.calls[0][0];
    expect(msg.subject).toMatch(/Your sign-in for Framar Salon/);
    expect(msg.text).toMatch(/current password keeps working/);
    expect(msg.text).toMatch(/Password: the one Owner gave you/);
    expect(db.staff_accounts[0].password_hash).toBeTruthy();
    expect((await as(request(app).post('/api/team/logins/st-1/invite'))).status).toBe(429);
    expect((await as(request(app).post('/api/team/logins/st-solo/invite'))).status).toBe(404);
  });

  test('a team member cannot send invites', async () => {
    // Staff sessions are stopped by authMiddleware (not in STAFF_ROUTES)
    expect(require('../../server/staffAccess').isStaffAllowed('POST', '/api/team/logins/st-1/invite')).toBe(false);
  });

  test('invited (no password yet) cannot sign in with any password', async () => {
    db.staff_accounts.push({ id: 'st-new', business_id: 'biz-1', member_name: 'Jason Lee', email: 'jason@framar.test', password_hash: null, password_changed_at: PW_TIME });
    const res = await request(authApp()).post('/auth/login').send({ email: 'jason@framar.test', password: 'Anything#1' });
    expect(res.status).toBe(401);
  });

  test('set password from the invite link: signs them in; the link then stops working', async () => {
    db.staff_accounts.push({ id: 'st-new', business_id: 'biz-1', member_name: 'Jason Lee', email: 'jason@framar.test', password_hash: null, password_changed_at: PW_TIME });
    const { staffPasswordToken } = require('../../server/staffInvite');
    const token = staffPasswordToken(db.staff_accounts[2], 'invite');
    const app = authApp();

    const page = await request(app).get(`/auth/staff/set-password?token=${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toMatch(/Set your password/);
    expect(page.text).toMatch(/Framar Salon/);

    expect((await request(app).post('/auth/staff/set-password').send({ token, password: 'short' })).status).toBe(400);
    const res = await request(app).post('/auth/staff/set-password').send({ token, password: 'MyOwn#Pass1' });
    expect(res.status).toBe(200);
    const session = new URL(res.body.redirect).searchParams.get('token');
    expect(jwt.verify(session, process.env.JWT_SECRET)).toMatchObject({ role: 'staff', staffId: 'st-new' });
    expect(bcrypt.compareSync('MyOwn#Pass1', db.staff_accounts[2].password_hash)).toBe(true);

    db.staff_accounts[2].password_changed_at = '2026-12-01T00:00:00.000Z'; // what the real DB stores
    expect((await request(app).post('/auth/staff/set-password').send({ token, password: 'Again#Pass2' })).status).toBe(400);
    expect((await request(app).get(`/auth/staff/set-password?token=${token}`)).status).toBe(400);
  });

  test('link stops working when the owner changes their email, and bad tokens are refused', async () => {
    const { staffPasswordToken } = require('../../server/staffInvite');
    const token = staffPasswordToken(db.staff_accounts[0], 'invite');
    db.staff_accounts[0].email = 'priya.new@framar.test';
    const app = authApp();
    expect((await request(app).post('/auth/staff/set-password').send({ token, password: 'MyOwn#Pass1' })).status).toBe(400);
    const reset = jwt.sign({ email: 'owner@framar.test', purpose: 'password-reset' }, process.env.JWT_SECRET);
    expect((await request(app).post('/auth/staff/set-password').send({ token: reset, password: 'MyOwn#Pass1' })).status).toBe(400);
  });

  test('forgot password works for team members (same answer for unknown emails)', async () => {
    const app = authApp();
    const res = await request(app).post('/auth/forgot-password').send({ email: 'Priya@Framar.test' });
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const msg = send.mock.calls[0][0];
    expect(msg.to).toBe('priya@framar.test');
    expect(jwt.verify(linkToken(msg.text), process.env.JWT_SECRET)).toMatchObject({ kind: 'reset', staffId: 'st-1' });
    const unknown = await request(app).post('/auth/forgot-password').send({ email: 'nobody@x.test' });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(res.body);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('buildInviteEmail', () => {
  const { buildInviteEmail } = require('../../server/staffInvite');
  test('escapes names in HTML; demo shop replies go to Bimbly; owner_name wins', () => {
    const msg = buildInviteEmail(
      { name: 'Tom & <Jerry>', email: 'demo@bimblyai.com', owner_name: 'Daniela Moreno', team_members: [{ name: 'Someone' }] },
      { member_name: 'Marco <b>Bellini', email: 'marco@x.test', password_hash: 'h' }, 'https://x.test/link');
    expect(msg.html).not.toMatch(/<Jerry>|<b>Bellini/);
    expect(msg.html).toMatch(/Tom &amp; &lt;Jerry&gt;/);
    expect(msg.replyTo).toBe('hello@bimblyai.com');
    expect(msg.text).toMatch(/Daniela Moreno at Tom & <Jerry> has given you access/);
  });
});
