'use strict';

// POST /api/bookings/:id/cancel: the shop cancels a booking from the dashboard.

const request = require('supertest');
const express = require('express');

let rows;       // bookings in the fake database
let updates;    // [{ table, values, filters }]
let calendar;
let sms;
let slot = { available: true };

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
      if (table === 'businesses') return Promise.resolve({ data: { id: 'biz-1', name: 'Framar Salon', twilio_phone: '+13655135226', google_access_token: 'a', google_refresh_token: 'r' }, error: null });
      const row = rows.find(r => r.id === filters.id && (!filters.business_id || r.business_id === filters.business_id));
      if (!row) return Promise.resolve({ data: null, error: { message: 'not found' } });
      if (values) { updates.push({ table, values, filters: { ...filters } }); Object.assign(row, values); }
      return Promise.resolve({ data: { ...row }, error: null });
    };
    self.then = (res, rej) => Promise.resolve({ data: [], error: null }).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: table => chain(table) }) }));
  jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
  jest.doMock('googleapis', () => ({ google: { auth: { OAuth2: jest.fn() }, calendar: jest.fn() } }));
  calendar = { createCalendarEvent: jest.fn(), deleteCalendarEvent: jest.fn(async () => true) };
  sms = { sendCustomerSMS: jest.fn(), sendCancellationSMS: jest.fn(async () => true) };
  jest.doMock('../../server/calendarService', () => calendar);
  jest.doMock('../../server/notificationService', () => sms);
  jest.doMock('../../server/reminderService', () => ({ maybeScheduleReminder: jest.fn() }));
  jest.doMock('../../server/availabilityService', () => ({ checkSlot: jest.fn(async () => slot) }));
  jest.doMock('../../server/authMiddleware', () => (req, res, next) => { req.business = { id: 'biz-1', email: 'shop@example.com' }; next(); });
  const app = express();
  app.use(express.json());
  app.use(require('../../server/dashboardRoutes'));
  return app;
}

beforeEach(() => {
  rows = [
    { id: 'bk-1', business_id: 'biz-1', status: 'confirmed', customer_name: 'Sam Daniels', customer_phone: '+16472937171', appointment_date: '2030-01-15', appointment_time: '12:00:00', service_ids: ["Men's Cut & Finish – Stylist"], google_calendar_event_id: 'evt-1' },
    { id: 'bk-2', business_id: 'biz-1', status: 'cancelled' },
    { id: 'bk-other', business_id: 'biz-2', status: 'confirmed' },
    { id: 'bk-past-cancelled', business_id: 'biz-1', status: 'cancelled', cancelled_at: '2026-01-01T00:00:00Z', appointment_date: '2020-01-15', appointment_time: '10:00:00' },
    { id: 'bk-future-cancelled', business_id: 'biz-1', status: 'cancelled', cancelled_at: '2026-01-01T00:00:00Z', appointment_date: '2099-01-15', appointment_time: '10:00:00', preferred_barber: 'Aiden Clarke', service_ids: ['Cut'] },
  ];
  slot = { available: true };
});

test('cancels: status, time stamp, calendar event removed, no text unless asked', async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-1/cancel').send({});
  expect(res.status).toBe(200);
  expect(res.body.booking.status).toBe('cancelled');
  expect(res.body.booking.cancelled_at).toEqual(expect.any(String));
  expect(calendar.deleteCalendarEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'biz-1' }), 'evt-1');
  expect(sms.sendCancellationSMS).not.toHaveBeenCalled();
  expect(res.body.texted).toBe(false);
});

test('textCustomer sends the cancellation text', async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-1/cancel').send({ textCustomer: true });
  expect(res.status).toBe(200);
  expect(sms.sendCancellationSMS).toHaveBeenCalledTimes(1);
  expect(res.body.texted).toBe(true);
});

test('already cancelled → 409, nothing changes', async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-2/cancel').send({});
  expect(res.status).toBe(409);
  expect(updates).toHaveLength(0);
});

test("another shop's booking → 404", async () => {
  const res = await request(buildApp()).post('/api/bookings/bk-other/cancel').send({});
  expect(res.status).toBe(404);
  expect(updates).toHaveLength(0);
});

test('cancellation text wording', () => {
  jest.resetModules();
  jest.doMock('@sendgrid/mail', () => ({ setApiKey: jest.fn(), send: jest.fn() }));
  jest.doMock('twilio', () => () => ({ messages: { create: jest.fn() } }));
  const { cancellationMessage } = jest.requireActual('../../server/notificationService');
  const msg = cancellationMessage({ name: 'Framar Salon' }, { customer_name: 'Sam Daniels', service_ids: ["Men's Cut & Finish – Stylist"], appointment_date: '2026-11-28', appointment_time: '12:00:00' });
  expect(msg).toBe("Hi Sam, your Men's Cut & Finish – Stylist appointment at Framar Salon on Saturday, November 28 at 12PM has been cancelled. Call or text us at this number to rebook.");
});

describe('POST /api/bookings/:id/status (completed / no-show / undo)', () => {
  test.each(['completed', 'no-show', 'confirmed'])('%s', async status => {
    const res = await request(buildApp()).post('/api/bookings/bk-1/status').send({ status });
    expect(res.status).toBe(200);
    expect(res.body.booking.status).toBe(status);
    expect(sms.sendCancellationSMS).not.toHaveBeenCalled();
  });

  test('anything else → 400', async () => {
    const res = await request(buildApp()).post('/api/bookings/bk-1/status').send({ status: 'cancelled' });
    expect(res.status).toBe(400);
    expect(updates).toHaveLength(0);
  });

  test('a cancelled booking can only be restored, not marked completed', async () => {
    const res = await request(buildApp()).post('/api/bookings/bk-2/status').send({ status: 'completed' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Restore it first/);
  });

  test('restore a past cancelled booking: back to confirmed, cancelled_at cleared', async () => {
    const res = await request(buildApp()).post('/api/bookings/bk-past-cancelled/status').send({ status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ status: 'confirmed', cancelled_at: null });
  });

  test('restore a future booking only if the time is still free', async () => {
    slot = { available: false, reason: 'member_busy' };
    const app = buildApp();
    const taken = await request(app).post('/api/bookings/bk-future-cancelled/status').send({ status: 'confirmed' });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatch(/booked since with Aiden Clarke/);
    slot = { available: true };
    const free = await request(app).post('/api/bookings/bk-future-cancelled/status').send({ status: 'confirmed' });
    expect(free.status).toBe(200);
    expect(free.body.booking.status).toBe('confirmed');
  });

  test("another shop's booking → 404", async () => {
    const res = await request(buildApp()).post('/api/bookings/bk-other/status').send({ status: 'completed' });
    expect(res.status).toBe(404);
  });
});
