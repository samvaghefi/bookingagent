'use strict';

// Clients are matched by phone digits, so different formats are one person.

let rows;
let inserted;

function load() {
  jest.resetModules();
  inserted = [];
  const chain = result => {
    const self = {};
    let phones = null;
    ['select', 'eq', 'limit', 'single'].forEach(m => { self[m] = () => self; });
    self.in = (col, list) => { phones = list; return self; };
    self.insert = rec => { inserted.push(rec); return chain({ data: { id: 'new' }, error: null }); };
    self.then = (res, rej) => Promise.resolve(
      phones ? { data: rows.filter(r => phones.includes(r.phone)), error: null } : result
    ).then(res, rej);
    return self;
  };
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => chain({ data: [], error: null }) }) }));
  return require('../../server/clientService');
}

test('phoneKey and toE164 treat every format of a number the same', () => {
  const { phoneKey, toE164 } = load();
  for (const p of ['+16475551234', '16475551234', '6475551234', '(647) 555-1234', '647 555 1234']) {
    expect(phoneKey(p)).toBe('6475551234');
    expect(toE164(p)).toBe('+16475551234');
  }
});

test('ensureClient adds a new customer once, stored as +1XXXXXXXXXX', async () => {
  rows = [];
  const { ensureClient } = load();
  await ensureClient('biz', { name: 'Alice James', phone: '647 239 7654' });
  expect(inserted).toEqual([{ business_id: 'biz', name: 'Alice James', phone: '+16472397654' }]);
});

test('ensureClient finds an existing client saved in another format and leaves it alone', async () => {
  rows = [{ id: 'c1', name: 'Alice James', phone: '6472397654' }];
  const { ensureClient } = load();
  const c = await ensureClient('biz', { name: 'Alice J', phone: '+16472397654' });
  expect(c.id).toBe('c1');
  expect(inserted).toHaveLength(0);
});

test('ensureClient skips customers without a usable name or phone', async () => {
  rows = [];
  const { ensureClient } = load();
  await ensureClient('biz', { name: '', phone: '6475551234' });
  await ensureClient('biz', { name: 'Bo', phone: '' });
  expect(inserted).toHaveLength(0);
});

// Real case: a test caller booked as "Sam Daniels", then as "Sam Smith" from the same
// phone. One phone, two people: Sam Smith must get their own client.
test('ensureClient adds a different person who shares a phone', async () => {
  rows = [{ id: 'c1', name: 'Sam Daniels', phone: '+16472937171' }];
  const { ensureClient } = load();
  await ensureClient('biz', { name: 'Sam Smith', phone: '+16472937171' });
  expect(inserted).toEqual([{ business_id: 'biz', name: 'Sam Smith', phone: '+16472937171' }]);
});

test('ensureClient reuses the client when the name is the same person', async () => {
  rows = [{ id: 'c1', name: 'Sam Smith', phone: '+16472937171' }];
  const { ensureClient } = load();
  for (const name of ['sam smith', 'Sam', 'Sam S']) {
    const c = await ensureClient('biz', { name, phone: '647-293-7171' });
    expect(c.id).toBe('c1');
  }
  expect(inserted).toHaveLength(0);
});

describe('sameName', () => {
  const { sameName } = load();
  test.each([
    ['Sam Smith', 'Sam Smith', true], ['Sam', 'Sam Smith', true], ['Sam Daniel', 'Sam Daniels', true],
    ['Alice J', 'Alice James', true], ['Sam Smith', 'Sam Daniels', false], ['Smith', 'Sam Smith', false],
    ['Jo', 'John', false], ['', 'Sam', false],
  ])('%s / %s → %s', (a, b, expected) => expect(sameName(a, b)).toBe(expected));
});

describe('bookings and stats per client when a phone is shared', () => {
  const { bookingsByClient, statsByClient } = load();
  const clients = [
    { id: 'daniels', name: 'Sam Daniels', phone: '+16472937171', created_at: '2026-11-27T17:38:30Z' },
    { id: 'smith', name: 'Sam Smith', phone: '+16472937171', created_at: '2026-11-27T19:00:00Z' },
    { id: 'ana', name: 'Ana Lee', phone: '+14165550100', created_at: '2026-01-01T00:00:00Z' },
  ];
  const bookings = [
    { customer_name: 'Sam Daniels', customer_phone: '6472937171', appointment_date: '2026-11-28', service_ids: ["Men's Cut"] },
    { customer_name: 'Sam Smith', customer_phone: '+16472937171', appointment_date: '2026-12-01', service_ids: ['Colour'], preferred_barber: 'Priya Shah' },
    { customer_name: 'Sam Smith', customer_phone: '+16472937171', appointment_date: '2026-12-03', service_ids: ['Colour'] },
    { customer_name: 'Someone Else', customer_phone: '+16472937171', appointment_date: '2026-12-05', service_ids: ['Cut'] },
    { customer_name: 'Ana', customer_phone: '416 555 0100', appointment_date: '2026-11-01', service_ids: ['Cut'] },
  ];

  test('each booking goes to the client with that phone and name; unknown names to the first client', () => {
    const map = bookingsByClient(clients, bookings);
    expect(map.get('smith').map(b => b.appointment_date)).toEqual(['2026-12-01', '2026-12-03']);
    expect(map.get('daniels').map(b => b.appointment_date)).toEqual(['2026-11-28', '2026-12-05']);
    expect(map.get('ana')).toHaveLength(1); // only client on that phone: name doesn't matter
  });

  test('stats are per client', () => {
    const stats = statsByClient(clients, bookings);
    expect(stats.smith).toEqual({ visit_count: 2, last_visit: '2026-12-03', preferred_service: 'Colour', preferred_barber: 'Priya Shah' });
    expect(stats.daniels.visit_count).toBe(2);
  });
});

describe('visits are past, kept bookings only', () => {
  const { statsByClient } = load();
  const clients = [{ id: 'ana', name: 'Ana Lee', phone: '+14165550100', created_at: '2026-01-01T00:00:00Z' }];
  const b = (date, status, service = 'Cut', barber = 'Jay') => ({ customer_name: 'Ana Lee', customer_phone: '+14165550100', appointment_date: date, status, service_ids: [service], preferred_barber: barber });
  const bookings = [
    b('2026-11-01', 'completed', 'Cut', 'Jay'),
    b('2026-11-10', 'completed', 'Cut', 'Jay'),
    b('2026-11-20', 'cancelled', 'Colour', 'Priya'),
    b('2026-11-25', 'no-show', 'Colour', 'Priya'),
    b('2026-11-29', 'confirmed', 'Colour', 'Priya'), // today: counts
    b('2026-12-09', 'confirmed', 'Colour', 'Priya'), // upcoming: not a visit yet
  ];

  test('upcoming, cancelled and no-show bookings are not visits', () => {
    const s = statsByClient(clients, bookings, '2026-11-29').ana;
    expect(s.visit_count).toBe(3);
    expect(s.last_visit).toBe('2026-11-29');
    expect(s.preferred_service).toBe('Cut');
    expect(s.preferred_barber).toBe('Jay');
  });

  test('no visits yet: zero and no last visit', () => {
    const s = statsByClient(clients, [b('2026-12-09', 'confirmed')], '2026-11-29').ana;
    expect(s).toEqual({ visit_count: 0, last_visit: null, preferred_service: null, preferred_barber: null });
  });
});

// ── New or returning customer (decided from the shop's records, not by the AI) ──
describe('hasPastVisit', () => {
  const { hasPastVisit } = require('../../server/clientService');
  const today = '2026-12-04';
  const visit = (name, date, status = 'completed') => ({ customer_name: name, customer_phone: '+16475551234', appointment_date: date, status });

  test('a past visit that happened → returning', () => {
    expect(hasPastVisit({ name: 'Sarah Lee', clients: [], bookings: [visit('Sarah Lee', '2026-11-20')], today })).toBe(true);
  });
  test('no bookings → new', () => {
    expect(hasPastVisit({ name: 'Sarah Lee', clients: [], bookings: [], today })).toBe(false);
  });
  test('only cancelled or no-show bookings → still new', () => {
    const bookings = [visit('Sarah Lee', '2026-11-20', 'cancelled'), visit('Sarah Lee', '2026-11-25', 'no-show')];
    expect(hasPastVisit({ name: 'Sarah Lee', clients: [], bookings, today })).toBe(false);
  });
  test('only an upcoming booking → still new', () => {
    expect(hasPastVisit({ name: 'Sarah Lee', clients: [], bookings: [visit('Sarah Lee', '2026-12-10', 'confirmed')], today })).toBe(false);
  });
  test('shared phone: another person on the same number does not make the caller returning', () => {
    const clients = [{ id: 'c1', name: 'Mike Lee', phone: '+16475551234', created_at: '2026-01-01' }];
    expect(hasPastVisit({ name: 'Sarah Lee', clients, bookings: [visit('Mike Lee', '2026-11-20')], today })).toBe(false);
  });
  test('shared phone: each person counts their own visits', () => {
    const clients = [
      { id: 'c1', name: 'Mike Lee', phone: '+16475551234', created_at: '2026-01-01' },
      { id: 'c2', name: 'Sarah Lee', phone: '+16475551234', created_at: '2026-02-01' },
    ];
    const bookings = [visit('Mike Lee', '2026-11-20'), visit('Sarah Lee', '2026-11-22')];
    expect(hasPastVisit({ name: 'Sarah', clients, bookings, today })).toBe(true);
    expect(hasPastVisit({ name: 'Mike Lee', clients, bookings, today })).toBe(true);
    expect(hasPastVisit({ name: 'Tom Lee', clients, bookings, today })).toBe(false);
  });
  test('booking made under a shorter name still counts ("Sarah" = "Sarah Lee")', () => {
    expect(hasPastVisit({ name: 'Sarah Lee', clients: [], bookings: [visit('Sarah', '2026-11-20')], today })).toBe(true);
  });
  test('placeholder or missing name → new, never guessed', () => {
    const bookings = [visit('Phone caller (name not given)', '2026-11-20')];
    expect(hasPastVisit({ name: 'Phone caller (name not given)', clients: [], bookings, today })).toBe(false);
    expect(hasPastVisit({ name: '', clients: [], bookings: [visit('Sarah', '2026-11-20')], today })).toBe(false);
  });
});

describe('isReturningCustomer', () => {
  function loadWith({ clients = [], bookings = [], error = null }) {
    jest.resetModules();
    const chain = table => {
      const self = {};
      ['select', 'eq', 'in'].forEach(m => { self[m] = () => self; });
      self.then = (res, rej) => Promise.resolve(error ? { data: null, error } : { data: table === 'clients' ? clients : bookings, error: null }).then(res, rej);
      return self;
    };
    jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({ from: t => chain(t) }) }));
    return require('../../server/clientService');
  }
  const biz = { id: 'biz', timezone: 'America/Toronto' };

  test('hidden caller ID / no phone → new without a lookup', async () => {
    const { isReturningCustomer } = loadWith({});
    expect(await isReturningCustomer(biz, { name: 'Sarah', phone: '' })).toBe(false);
    expect(await isReturningCustomer(biz, { name: 'Sarah', phone: 'anonymous' })).toBe(false);
  });
  test('past visit on file → returning', async () => {
    const { isReturningCustomer } = loadWith({ bookings: [{ id: 'b1', customer_name: 'Sarah Lee', customer_phone: '6475551234', appointment_date: '2026-01-05', status: 'completed' }] });
    expect(await isReturningCustomer(biz, { name: 'Sarah Lee', phone: '+16475551234' })).toBe(true);
  });
  test('database error → null (keep what we had), never throws', async () => {
    const { isReturningCustomer } = loadWith({ error: { message: 'down' } });
    expect(await isReturningCustomer(biz, { name: 'Sarah Lee', phone: '+16475551234' })).toBeNull();
  });
});

describe('callerOnFileFrom (who is calling, from caller ID)', () => {
  const { callerOnFileFrom } = require('../../server/clientService');
  const today = '2026-12-04';
  const bk = (name, date, status = 'completed') => ({ customer_name: name, customer_phone: '+16475551234', appointment_date: date, status });
  const cl = (id, name, created_at) => ({ id, name, phone: '+16475551234', created_at });

  test('nothing on file → new', () => {
    expect(callerOnFileFrom({ clients: [], bookings: [], today })).toEqual({ kind: 'new' });
  });
  test('one person with a past visit → their name', () => {
    expect(callerOnFileFrom({ clients: [cl('c1', 'Sarah Lee', '2026-01-01')], bookings: [bk('Sarah Lee', '2026-11-01')], today })).toEqual({ kind: 'one', name: 'Sarah Lee' });
  });
  test('a client with only cancelled or upcoming bookings is not "returning"', () => {
    expect(callerOnFileFrom({ clients: [cl('c1', 'Sarah Lee', '2026-01-01')], bookings: [bk('Sarah Lee', '2026-11-01', 'cancelled'), bk('Sarah Lee', '2026-12-20', 'confirmed')], today })).toEqual({ kind: 'new' });
  });
  test('two people with past visits on one phone → several, no names', () => {
    const r = callerOnFileFrom({ clients: [cl('c1', 'Sarah Lee', '2026-01-01'), cl('c2', 'Mike Lee', '2026-02-01')], bookings: [bk('Sarah Lee', '2026-11-01'), bk('Mike Lee', '2026-11-02')], today });
    expect(r).toEqual({ kind: 'several', count: 2 });
  });
  test('shared phone where only one person has visited → that person', () => {
    const r = callerOnFileFrom({ clients: [cl('c1', 'Sarah Lee', '2026-01-01'), cl('c2', 'Mike Lee', '2026-02-01')], bookings: [bk('Mike Lee', '2026-11-02')], today });
    expect(r).toEqual({ kind: 'one', name: 'Mike Lee' });
  });
  test('"Sam" and "Sam Smith" are one person; the placeholder name is never used', () => {
    expect(callerOnFileFrom({ clients: [cl('c1', 'Sam Smith', '2026-01-01')], bookings: [bk('Sam', '2026-11-01'), bk('Phone caller (name not given)', '2026-11-03')], today })).toEqual({ kind: 'one', name: 'Sam Smith' });
  });
});

describe('last visit ("same as last time?")', () => {
  const { callerOnFileFrom } = require('../../server/clientService');
  const today = '2026-12-04';
  const menu = { services: ["Men's Haircut", 'Skin Fade', 'Beard Trim'], team: ['Alex', 'Jordan'] };
  const bk = (date, svc, who, status = 'completed', name = 'Daniel Okafor') => ({ customer_name: name, customer_phone: '+16475551234', appointment_date: date, appointment_time: '10:00:00', service_ids: svc, preferred_barber: who, status });
  const clients = [{ id: 'c1', name: 'Daniel Okafor', phone: '+16475551234', created_at: '2026-01-01' }];

  test('most recent visit that happened; cancelled and upcoming ones are skipped', () => {
    const bookings = [bk('2026-10-01', ["Men's Haircut"], 'Alex'), bk('2026-11-20', ['Skin Fade'], 'Jordan'), bk('2026-11-28', ['Beard Trim'], 'Alex', 'cancelled'), bk('2026-12-10', ['Beard Trim'], 'Alex', 'confirmed')];
    expect(callerOnFileFrom({ clients, bookings, today, lastVisit: menu })).toEqual({ kind: 'one', name: 'Daniel Okafor', lastVisit: { service: 'Skin Fade', teamMember: 'Jordan' } });
  });
  test('team member who has left → service only; service no longer offered → no last visit', () => {
    expect(callerOnFileFrom({ clients, bookings: [bk('2026-11-20', ['Skin Fade'], 'Taylor')], today, lastVisit: menu }).lastVisit).toEqual({ service: 'Skin Fade', teamMember: null });
    expect(callerOnFileFrom({ clients, bookings: [bk('2026-11-20', ['Hot Towel Shave'], 'Alex')], today, lastVisit: menu }).lastVisit).toBeUndefined();
  });
  test('only when asked for (every shop gets the greeting; the last visit is preview-only)', () => {
    expect(callerOnFileFrom({ clients, bookings: [bk('2026-11-20', ['Skin Fade'], 'Jordan')], today }).lastVisit).toBeUndefined();
  });
});

test('last visit: a team member who no longer does that service is left out (Framar, 2026-12-04)', () => {
  const { callerOnFileFrom } = require('../../server/clientService');
  const clients = [{ id: 'c1', name: 'Sam Vaghefi', phone: '+16472937171', created_at: '2026-01-01' }];
  const bookings = [{ customer_name: 'Sam', customer_phone: '+16472937171', appointment_date: '2026-12-02', appointment_time: '14:00:00', service_ids: ["Men's Cut & Finish – Senior Stylist"], preferred_barber: 'Marco Bellini', status: 'confirmed' }];
  const lastVisit = {
    services: [{ name: "Men's Cut & Finish – Senior Stylist", staff_roles: ['Senior Stylist'] }],
    team: [{ name: 'Marco Bellini', role: 'Creative Director' }, { name: 'Jason Lee', role: 'Senior Stylist' }],
  };
  expect(callerOnFileFrom({ clients, bookings, today: '2026-12-04', lastVisit }).lastVisit).toEqual({ service: "Men's Cut & Finish – Senior Stylist", teamMember: null });
  bookings[0].preferred_barber = 'Jason Lee';
  expect(callerOnFileFrom({ clients, bookings, today: '2026-12-04', lastVisit }).lastVisit).toEqual({ service: "Men's Cut & Finish – Senior Stylist", teamMember: 'Jason Lee' });
});
