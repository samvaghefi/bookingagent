'use strict';

const request = require('supertest');
const express = require('express');

// ── Shared fixtures ───────────────────────────────────────────────────────────

const BUSINESS = {
  id: 'biz-123',
  name: "Sam's Barbershop",
  address: '200 Goulding Ave',
  business_hours: {
    tuesday:  { open: '09:00', close: '18:00', closed: false },
    saturday: { open: '09:00', close: '17:00', closed: false },
    sunday:   { open: '09:00', close: '17:00', closed: true  },
  },
  timezone: 'America/Toronto',
  business_type: 'Barbershop',
  barbers: [],
  team_members: [],
  is_active: true,
  deposit_enabled: false,
  google_access_token: null,
  google_refresh_token: null,
};

const SERVICES = [
  { id: 'svc-1', name: "Men's Haircut", price: 35, duration_minutes: 30, description: null },
  { id: 'svc-2', name: 'Beard Trim',    price: 20, duration_minutes: 20, description: null },
];

const CONNECTED = { payments_mode: 'test', stripe_connect_account_id: 'acct_1', stripe_connect_status: 'active' };

const BOOKING_RECORD = {
  id: 'booking-1', business_id: 'biz-123',
  customer_name: 'John Smith', appointment_date: '2026-03-24', appointment_time: '10:00:00',
};

// ── Supabase chain builder ────────────────────────────────────────────────────
// Returns an object where every method returns itself (builder pattern),
// with terminal methods (single/maybeSingle) resolving to the given value.

function chain(result) {
  const self = {};
  ['select','eq','neq','or','order','gte','lte','in','limit','not'].forEach(m => {
    self[m] = () => chain(result);
  });
  self.then = (res, rej) => Promise.resolve(result).then(res, rej); // awaitable like a real query
  self.single      = () => Promise.resolve(result);
  self.maybeSingle = () => Promise.resolve(result);
  self.insert      = () => chain(result);  // supports .insert().select().single()
  self.update      = () => chain(result);
  return self;
}

// ── App factory using jest.doMock (not hoisted) ───────────────────────────────

function buildApp(supabaseMock) {
  jest.resetModules();

  jest.doMock('@supabase/supabase-js', () => ({
    createClient: () => supabaseMock,
  }));
  jest.doMock('../../server/calendarService', () => ({
    getFreeBusy:         jest.fn().mockResolvedValue([]),
    createCalendarEvent: jest.fn().mockResolvedValue(null),
  }));
  jest.doMock('../../server/notificationService', () => ({
    sendCustomerSMS: jest.fn().mockResolvedValue(null),
    sendOwnerEmail:  jest.fn().mockResolvedValue(null),
    sendDepositSMS:  jest.fn().mockResolvedValue(true),
  }));
  jest.doMock('../../server/depositService', () => ({
    createDepositToken: jest.fn().mockReturnValue('tok_test'),
  }));
  jest.doMock('../../server/reminderService', () => ({
    maybeScheduleReminder: jest.fn().mockResolvedValue(undefined),
  }));

  const router = require('../../server/bookingPageRoutes');
  const app = express();
  app.use(express.json());
  app.use(router);
  return app;
}

// ── GET /api/book/:businessId/info ────────────────────────────────────────────

describe('GET /api/book/:businessId/info', () => {
  test('returns 200 with business and services', () => {
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: BUSINESS, error: null });
        if (table === 'services')   return { select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: SERVICES, error: null }) }) }) }) };
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    return request(app).get('/api/book/biz-123/info').then(res => {
      expect(res.status).toBe(200);
      expect(res.body.business).toBeDefined();
      expect(Array.isArray(res.body.services)).toBe(true);
      expect(res.body.services.length).toBe(2);
    });
  });

  test('normalises legacy string barbers to { name, role, calendarId }', () => {
    const bizWithStrings = { ...BUSINESS, barbers: ['Sam', 'Alex'], team_members: null };
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: bizWithStrings, error: null });
        if (table === 'services')   return { select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }) };
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    return request(app).get('/api/book/biz-123/info').then(res => {
      expect(res.status).toBe(200);
      expect(res.body.business.barbers[0]).toEqual({ name: 'Sam', role: '', calendarId: '' });
      expect(res.body.business.barbers[1]).toEqual({ name: 'Alex', role: '', calendarId: '' });
    });
  });

  test('preserves role field from team_members column', () => {
    const bizWithRoles = { ...BUSINESS, team_members: [{ name: 'Sam', role: 'Barber', calendarId: '' }], barbers: [] };
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: bizWithRoles, error: null });
        if (table === 'services')   return { select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }) };
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    return request(app).get('/api/book/biz-123/info').then(res => {
      expect(res.status).toBe(200);
      expect(res.body.business.team_members[0]).toEqual({ name: 'Sam', role: 'Barber', calendarId: '' });
      expect(res.body.business.team_members[0].role).toBe('Barber');
    });
  });

  test('returns business_type in /info response', () => {
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: BUSINESS, error: null });
        if (table === 'services')   return { select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: SERVICES, error: null }) }) }) }) };
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    return request(app).get('/api/book/biz-123/info').then(res => {
      expect(res.status).toBe(200);
      expect(res.body.business.business_type).toBeDefined();
      expect(res.body.business.business_type).toBe('Barbershop');
    });
  });

  test('team_members preferred over barbers when both present', () => {
    const biz = {
      ...BUSINESS,
      team_members: [{ name: 'Sam', role: 'Barber', calendarId: '' }],
      barbers: [{ name: 'OldData', calendarId: '' }],
    };
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: biz, error: null });
        if (table === 'services')   return { select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }) };
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    return request(app).get('/api/book/biz-123/info').then(res => {
      expect(res.status).toBe(200);
      expect(res.body.business.team_members[0].name).toBe('Sam');
      expect(res.body.business.team_members[0].role).toBe('Barber');
    });
  });

  test('returns 404 when business not found', () => {
    const supabase = { from: () => chain({ data: null, error: { message: 'not found' } }) };
    const app = buildApp(supabase);
    return request(app).get('/api/book/nonexistent/info').then(res => {
      expect(res.status).toBe(404);
    });
  });
});

// ── GET /api/book/:businessId/availability ────────────────────────────────────

function availabilityApp(bizOverride = {}) {
  const biz = { ...BUSINESS, ...bizOverride };
  const supabase = {
    from: (table) => {
      if (table === 'businesses') return chain({ data: biz, error: null });
      if (table === 'bookings')   return chain({ data: [], error: null });
      return chain({ data: [], error: null });
    },
  };
  return buildApp(supabase);
}

// Availability filters out slots that are already in the past, so dates must be
// computed relative to "now" rather than hardcoded. NEXT_TUESDAY is always at
// least one day in the future (in the business timezone), so all its slots are bookable.
const { DateTime } = require('luxon');
const TODAY_TZ      = DateTime.now().setZone('America/Toronto').startOf('day');
const NEXT_TUESDAY  = TODAY_TZ.plus({ days: ((2 - TODAY_TZ.weekday + 7) % 7) || 7 }); // weekday 2 = Tue
const NEXT_SUNDAY   = NEXT_TUESDAY.plus({ days: 5 }).toISODate();
const NEXT_WEDNESDAY = NEXT_TUESDAY.plus({ days: 1 }).toISODate();
const TUESDAY_DATE  = NEXT_TUESDAY.toISODate();

describe('GET /api/book/:businessId/availability', () => {
  test('returns 400 when date param is missing', () => {
    return request(availabilityApp()).get('/api/book/biz-123/availability').then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('returns 400 for invalid date format', () => {
    return request(availabilityApp()).get('/api/book/biz-123/availability?date=25-03-2026').then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('returns closed:true for Sunday (closed day)', () => {
    return request(availabilityApp()).get(`/api/book/biz-123/availability?date=${NEXT_SUNDAY}&duration=30`).then(res => {
      expect(res.status).toBe(200);
      expect(res.body.closed).toBe(true);
    });
  });

  test('returns slots array for Tuesday (open day)', () => {
    return request(availabilityApp()).get(`/api/book/biz-123/availability?date=${TUESDAY_DATE}&duration=30`).then(res => {
      expect(res.status).toBe(200);
      expect(res.body.closed).toBe(false);
      expect(Array.isArray(res.body.slots)).toBe(true);
      expect(res.body.slots.length).toBeGreaterThan(0);
    });
  });

  test('slot objects have time (HH:MM) and available (boolean) fields', () => {
    return request(availabilityApp()).get(`/api/book/biz-123/availability?date=${TUESDAY_DATE}&duration=30`).then(res => {
      const slot = res.body.slots[0];
      expect(slot).toHaveProperty('time');
      expect(/^\d{2}:\d{2}$/.test(slot.time)).toBe(true);
      expect(typeof slot.available).toBe('boolean');
    });
  });

  test('a day with no saved hours uses the Settings → Hours default (9 AM to 6 PM)', () => {
    // Wednesday not in BUSINESS.business_hours → same default the dashboard shows
    return request(availabilityApp()).get(`/api/book/biz-123/availability?date=${NEXT_WEDNESDAY}&duration=30`).then(res => {
      expect(res.body.closed).toBe(false);
      expect(res.body.slots[0].time).toBe('09:00');
      expect(res.body.slots[res.body.slots.length - 1].time).toBe('17:30');
    });
  });

  test('returns 404 when business not found', () => {
    const supabase = { from: () => chain({ data: null, error: { message: 'not found' } }) };
    return request(buildApp(supabase)).get(`/api/book/biz-123/availability?date=${TUESDAY_DATE}&duration=30`).then(res => {
      expect(res.status).toBe(404);
    });
  });
});

// ── POST /api/book/:businessId ────────────────────────────────────────────────

const VALID_BODY = {
  customerName:    'John Smith',
  customerPhone:   '+14165550000',
  customerEmail:   'john@example.com',
  service:         "Men's Haircut",
  appointmentDate: TUESDAY_DATE, // upcoming Tuesday: open 9–6, nothing booked
  appointmentTime: '10:00',
  duration_minutes: 30,
};

function bookingApp(bizOverride = {}) {
  const biz = { ...BUSINESS, ...bizOverride };
  const supabase = {
    from: (table) => {
      if (table === 'businesses') return chain({ data: biz, error: null });
      if (table === 'bookings') {
        return {
          ...chain({ data: [], error: null }), // availability re-check: no existing bookings
          insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: BOOKING_RECORD, error: null }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        };
      }
      return chain({ data: null, error: null });
    },
  };
  return buildApp(supabase);
}

describe('POST /api/book/:businessId', () => {
  test('200 + bookingId on valid input', () => {
    return request(bookingApp()).post('/api/book/biz-123').send(VALID_BODY).then(res => {
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.bookingId).toBeDefined();
    });
  });

  test('409 when the time was just taken', () => {
    const biz = { ...BUSINESS };
    const taken = [{ id: 'b1', appointment_date: TUESDAY_DATE, appointment_time: '10:00:00', duration_minutes: 30, preferred_barber: null, status: 'confirmed' }];
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: biz, error: null });
        if (table === 'bookings') return { ...chain({ data: taken, error: null }), insert: () => { throw new Error('must not insert'); } };
        return chain({ data: [], error: null });
      },
    };
    return request(buildApp(supabase)).post('/api/book/biz-123').send(VALID_BODY).then(res => {
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/just taken/);
    });
  });

  test('400 when required fields missing', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ customerName: 'John' }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('400 for invalid phone number', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ ...VALID_BODY, customerPhone: 'notaphone' }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('400 for invalid date format', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ ...VALID_BODY, appointmentDate: '24/03/2026' }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('400 for invalid time format (2 PM not HH:MM)', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ ...VALID_BODY, appointmentTime: '2 PM' }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('400 for invalid email', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ ...VALID_BODY, customerEmail: 'notanemail' }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('400 for out-of-range duration', () => {
    return request(bookingApp()).post('/api/book/biz-123').send({ ...VALID_BODY, duration_minutes: 999 }).then(res => {
      expect(res.status).toBe(400);
    });
  });

  test('deposit_required: false when deposit_enabled is false', () => {
    return request(bookingApp()).post('/api/book/biz-123').send(VALID_BODY).then(res => {
      expect(res.body.deposit_required).toBe(false);
    });
  });

  test('no deposit when deposits are on but the shop has no Stripe account (never on Bimbly\'s account)', () => {
    return request(bookingApp({ deposit_enabled: true, deposit_amount: 2000 })).post('/api/book/biz-123').send(VALID_BODY).then(res => {
      expect(res.body.deposit_required).toBe(false);
    });
  });

  test('deposits on: straight to Stripe\'s card page, no text until the card is saved', async () => {
    const app = bookingApp({ deposit_enabled: true, deposit_amount: 2000, ...CONNECTED });
    const payments = require('../../server/paymentsService');
    payments.createDepositCheckout = jest.fn().mockResolvedValue('https://checkout.stripe.com/c/setup/cs_dep');
    const notifications = require('../../server/notificationService');
    const res = await request(app).post('/api/book/biz-123').send(VALID_BODY);
    expect(res.body.deposit_required).toBe(true);
    expect(res.body.deposit_url).toMatch(/checkout\.stripe\.com/);
    expect(payments.createDepositCheckout).toHaveBeenCalledWith(expect.anything(), expect.anything(), { hold: true });
    await new Promise(r => setImmediate(r));
    expect(notifications.sendCustomerSMS).not.toHaveBeenCalled();
  });

  test('deposits on but Stripe fails: still booked, deposit link sent by text', async () => {
    const app = bookingApp({ deposit_enabled: true, deposit_amount: 2000, ...CONNECTED });
    const payments = require('../../server/paymentsService');
    payments.createDepositCheckout = jest.fn().mockRejectedValue(new Error('stripe down'));
    const notifications = require('../../server/notificationService');
    const res = await request(app).post('/api/book/biz-123').send(VALID_BODY);
    expect(res.status).toBe(200);
    expect(res.body.deposit_required).toBe(false);
    await new Promise(r => setTimeout(r, 20));
    expect(notifications.sendCustomerSMS).toHaveBeenCalled();
    expect(notifications.sendDepositSMS).toHaveBeenCalled();
  });

  test('404 when business not found', () => {
    const supabase = { from: () => chain({ data: null, error: { message: 'not found' } }) };
    return request(buildApp(supabase)).post('/api/book/biz-123').send(VALID_BODY).then(res => {
      expect(res.status).toBe(404);
    });
  });

  test('400 — PostgREST injection attempt in phone field', () => {
    return request(bookingApp()).post('/api/book/biz-123')
      .send({ ...VALID_BODY, customerPhone: '+1,eq.businesses.select.*' })
      .then(res => { expect(res.status).toBe(400); });
  });

  test('400 — SQL injection in appointmentDate', () => {
    return request(bookingApp()).post('/api/book/biz-123')
      .send({ ...VALID_BODY, appointmentDate: "2026-03-24'; DROP TABLE bookings;--" })
      .then(res => { expect(res.status).toBe(400); });
  });
});

describe('GET /legal/:page (booking page terms, privacy, cookies)', () => {
  const supabase = { from: () => chain({ data: null, error: null }) };

  test.each([
    ['terms', 'Online Booking Terms'],
    ['privacy', 'Booking Privacy Notice'],
    ['cookies', 'Booking Page Cookies'],
  ])('serves %s', (page, title) => request(buildApp(supabase)).get(`/legal/${page}`).then(res => {
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<title>${title}</title>`);
  }));

  test('404 for anything else', () => request(buildApp(supabase)).get('/legal/..%2Findex').then(res => {
    expect(res.status).toBe(404);
  }));

  test('booking page links to all three', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'public', 'book', 'index.html'), 'utf8');
    ['/legal/terms', '/legal/privacy', '/legal/cookies'].forEach(href => expect(html).toContain(`href="${href}"`));
  });
});

describe('Online payments on the booking page', () => {
  function payApp(bizOverride, { checkoutFails = false } = {}) {
    const biz = { ...BUSINESS, ...CONNECTED, ...bizOverride };
    const inserted = [];
    const supabase = {
      from: (table) => {
        if (table === 'businesses') return chain({ data: biz, error: null });
        if (table === 'services') return chain({ data: SERVICES, error: null });
        if (table === 'bookings') {
          return {
            ...chain({ data: [], error: null }),
            insert: (rec) => { inserted.push(rec); return { select: () => ({ single: () => Promise.resolve({ data: { ...BOOKING_RECORD, ...rec }, error: null }) }) }; },
            update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          };
        }
        return chain({ data: null, error: null });
      },
    };
    const app = buildApp(supabase);
    const payments = require('../../server/paymentsService');
    payments.createBookingCheckout = jest.fn(checkoutFails
      ? () => Promise.reject(new Error('stripe down'))
      : () => Promise.resolve('https://checkout.stripe.com/c/pay/cs_test_1'));
    payments.priceServices = jest.fn().mockResolvedValue({ items: [{ name: "Men's Haircut", cents: 3500 }], total: 3500 });
    const notifications = require('../../server/notificationService');
    return { app, inserted, payments, notifications };
  }

  test('info tells the page whether paying online is offered', async () => {
    const { app } = payApp({ online_payment: 'optional' });
    const res = await request(app).get('/api/book/biz-123/info');
    expect(res.body.business.online_payment).toBe('optional');
  });

  test('info: off when Stripe is not ready, whatever the setting', async () => {
    const { app } = payApp({ online_payment: 'required', stripe_connect_status: 'pending' });
    const res = await request(app).get('/api/book/biz-123/info');
    expect(res.body.business.online_payment).toBe('off');
  });

  test('required: sends the customer to Stripe and holds off the confirmation text', async () => {
    const { app, inserted, notifications } = payApp({ online_payment: 'required', deposit_enabled: true, deposit_amount: 2000 });
    const res = await request(app).post('/api/book/biz-123').send(VALID_BODY);
    expect(res.status).toBe(200);
    expect(res.body.payment_url).toMatch(/checkout\.stripe\.com/);
    expect(res.body.deposit_required).toBeUndefined();
    expect(inserted[0]).toMatchObject({ payment_status: 'pending', payment_required: true, payment_amount: 3500, deposit_status: 'none' });
    await new Promise(r => setImmediate(r));
    expect(notifications.sendCustomerSMS).not.toHaveBeenCalled();
  });

  test('optional + pay at the shop: booked straight away, no Stripe', async () => {
    const { app, inserted, payments, notifications } = payApp({ online_payment: 'optional' });
    const res = await request(app).post('/api/book/biz-123').send({ ...VALID_BODY, payOnline: false });
    expect(res.body.payment_url).toBeUndefined();
    expect(inserted[0]).toMatchObject({ payment_status: 'pay_in_person', payment_required: false });
    expect(payments.createBookingCheckout).not.toHaveBeenCalled();
    await new Promise(r => setImmediate(r));
    expect(notifications.sendCustomerSMS).toHaveBeenCalled();
  });

  test('optional + pay now: Stripe link, no text until they pay or leave Stripe', async () => {
    const { app, inserted, notifications } = payApp({ online_payment: 'optional' });
    const res = await request(app).post('/api/book/biz-123').send({ ...VALID_BODY, payOnline: true });
    expect(res.body.payment_url).toBeDefined();
    expect(inserted[0]).toMatchObject({ payment_status: 'pending', payment_required: false });
    await new Promise(r => setImmediate(r));
    expect(notifications.sendCustomerSMS).not.toHaveBeenCalled();
  });

  test('required but Stripe fails: booking is not kept', async () => {
    const { app } = payApp({ online_payment: 'required' }, { checkoutFails: true });
    const res = await request(app).post('/api/book/biz-123').send(VALID_BODY);
    expect(res.status).toBe(502);
  });

  test('optional but Stripe fails: still booked, pay at the shop', async () => {
    const { app } = payApp({ online_payment: 'optional' }, { checkoutFails: true });
    const res = await request(app).post('/api/book/biz-123').send({ ...VALID_BODY, payOnline: true });
    expect(res.status).toBe(200);
    expect(res.body.payment_failed).toBe(true);
  });

  test('pay page refuses a bad link', async () => {
    const { app } = payApp({});
    const res = await request(app).get('/pay/not-a-token');
    expect(res.status).toBe(400);
  });
});
