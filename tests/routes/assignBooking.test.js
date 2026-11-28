'use strict';

// GET /api/bookings/:id/assign-options and POST /api/bookings/:id/assign

const request = require('supertest');
const express = require('express');

let rows;
let updates;
let calendar;
let options;

function buildApp() {
  jest.resetModules();
  updates = [];
  const chain = table => {
    const filters = {};
    let values = null;
    const self = {};
    ['select', 'order', 'not', 'limit', 'gte', 'lte'].forEach(m => { self[m] = () => self; });
    self.eq = (col, val) => { filters[col] = val; return self; };
    self.update = v => { values = v; return self; };
    self.single = () => {
      if (table === 'businesses') return Promise.resolve({ data: { id: 'biz-1', google_access_token: 'a', google_refresh_token: 'r' }, error: null });
      const row = rows.find(r => r.id === filters.id && (!filters.business_id || r.business_id === filters.business_id));
      if (!row) return Promise.resolve({ data: null, error: { message: 'not found' } });
      if (values) { updates.push({ table, values }); Object.assign(row, values); }
      return Promise.resolve({ data: { ...row }, error: null });
    };
    self.then = (res, rej) => Promise.resolve({ data: [], error: null }).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: table => chain(table) }) }));
  jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
  jest.doMock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, calendar: jest.fn() } }));
  calendar = { createCalendarEvent: jest.fn(), deleteCalendarEvent: jest.fn(), updateCalendarEvent: jest.fn(async () => true) };
  jest.doMock('../../server/calendarService', () => calendar);
  jest.doMock('../../server/notificationService', () => ({ sendCustomerSMS: jest.fn(), sendCancellationSMS: jest.fn() }));
  jest.doMock('../../server/reminderService', () => ({ maybeScheduleReminder: jest.fn() }));
  jest.doMock('../../server/availabilityService', () => ({ checkSlot: jest.fn(), assignOptions: jest.fn(async () => options) }));
  jest.doMock('../../server/authMiddleware', () => (req, res, next) => { req.business = { id: 'biz-1' }; next(); });
  const app = express();
  app.use(express.json());
  app.use(require('../../server/dashboardRoutes'));
  return app;
}

const flush = () => new Promise(r => setImmediate(r));

beforeEach(() => {
  rows = [
    { id: 'bk-1', business_id: 'biz-1', status: 'confirmed', preferred_barber: null, customer_name: 'Sam Daniels', appointment_date: '2030-01-15', appointment_time: '12:00:00', google_calendar_event_id: 'evt-1' },
    { id: 'bk-2', business_id: 'biz-1', status: 'cancelled' },
    { id: 'bk-other', business_id: 'biz-2', status: 'confirmed' },
  ];
  options = { members: [
    { name: 'Priya Shah', role: 'Senior Stylist', current: false, canDo: true, conflict: null },
    { name: 'Jason Lee', role: 'Senior Stylist', current: false, canDo: true, conflict: { type: 'booking', name: 'Jane Doe', start: '11:30' } },
    { name: 'Aiden Clarke', role: 'Stylist', current: false, canDo: false, conflict: null },
  ] };
});

test('options: each member with a readable conflict', async () => {
  const res = await request(buildApp()).get('/api/bookings/bk-1/assign-options');
  expect(res.status).toBe(200);
  expect(res.body.members).toHaveLength(3);
  expect(res.body.members[1].conflictText).toBe('Jason Lee already has Jane Doe at 11:30 AM.');
  expect(res.body.members[1].conflictShort).toBe('Has Jane Doe at 11:30 AM');
  expect(res.body.members[0].conflictText).toBe('');
});

test('assigns a no-preference booking to a free member and updates the calendar event', async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-1/assign').send({ teamMember: 'priya shah' });
  expect(res.status).toBe(200);
  expect(res.body.booking.preferred_barber).toBe('Priya Shah');
  expect(res.body.from).toBeNull();
  await flush(); await flush();
  expect(calendar.updateCalendarEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'biz-1' }), expect.objectContaining({ preferred_barber: 'Priya Shah' }));
});

test('busy member → 409 member_busy, nothing saved; force assigns anyway', async () => {
  const app = buildApp();
  const res = await request(app).post('/api/bookings/bk-1/assign').send({ teamMember: 'Jason Lee' });
  expect(res.status).toBe(409);
  expect(res.body.reason).toBe('member_busy');
  expect(updates).toHaveLength(0);
  const forced = await request(app).post('/api/bookings/bk-1/assign').send({ teamMember: 'Jason Lee', force: true });
  expect(forced.status).toBe(200);
  expect(forced.body.booking.preferred_barber).toBe('Jason Lee');
});

test("member who doesn't do the service → 409 member_not_eligible", async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-1/assign').send({ teamMember: 'Aiden Clarke' });
  expect(res.status).toBe(409);
  expect(res.body.reason).toBe('member_not_eligible');
});

test('not on the team, already theirs, cancelled, other shop, no name', async () => {
  const app = buildApp();
  expect((await request(app).post('/api/bookings/bk-1/assign').send({ teamMember: 'Nobody' })).status).toBe(400);
  expect((await request(app).post('/api/bookings/bk-1/assign').send({})).status).toBe(400);
  options.members[0].current = true;
  expect((await request(app).post('/api/bookings/bk-1/assign').send({ teamMember: 'Priya Shah' })).status).toBe(400);
  expect((await request(app).post('/api/bookings/bk-2/assign').send({ teamMember: 'Priya Shah' })).status).toBe(409);
  expect((await request(app).post('/api/bookings/bk-other/assign').send({ teamMember: 'Priya Shah' })).status).toBe(404);
  expect(updates).toHaveLength(0);
});
