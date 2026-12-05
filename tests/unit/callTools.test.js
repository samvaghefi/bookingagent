'use strict';

// What the AI hears back from checkAvailability and the bookAppointment re-check.
// The data layer is mocked; the real decision logic (computeDay) is used.

const { DateTime } = require('luxon');

const TZ = 'America/Toronto';
const nextWeekday = n => { // next date (in a week or more) with luxon weekday n
  let d = DateTime.now().setZone(TZ).plus({ days: 7 });
  while (d.weekday !== n) d = d.plus({ days: 1 });
  return d.toISODate();
};
const MONDAY = nextWeekday(1);
const SUNDAY = nextWeekday(7);

const BUSINESS = {
  id: 'biz-1', timezone: TZ,
  business_hours: {
    monday: { open: '09:00', close: '12:00', closed: false },
    tuesday: { open: '09:00', close: '18:00', closed: false },
    sunday: { open: '09:00', close: '17:00', closed: true },
  },
  team_members: [{ name: 'Sam' }, { name: 'Jordan' }],
};

function load({ bookings = [], blockRows = [] } = {}) {
  jest.resetModules();
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
  const svc = require('../../server/availabilityService');
  jest.spyOn(svc, 'loadContext').mockImplementation(async business => ({
    business, tz: TZ, members: svc.normalizeMembers(business),
    services: [{ name: "Men's Haircut", duration_minutes: 30 }, { name: 'Skin Fade', duration_minutes: 60 }],
    bookings, blockRows, google: [],
  }));
  return require('../../server/callTools');
}

const booking = (date, time, member = null, dur = 30) => ({ id: time, appointment_date: date, appointment_time: `${time}:00`, duration_minutes: dur, preferred_barber: member, status: 'confirmed' });

describe('checkAvailability replies', () => {
  test('starts with today\'s date', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY });
    expect(reply).toMatch(/^Today is \w+day, \w+ \d+, \d{4} and it is \d{1,2}:\d{2} (AM|PM)\. /);
  });

  test('lists open ranges for a day', async () => {
    const { handleCheckAvailability } = load({ bookings: [booking(MONDAY, '10:00', 'Sam'), booking(MONDAY, '10:00', 'Jordan')] });
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, service: "Men's Haircut" });
    expect(reply).toContain('9 AM to 9:30 AM, and 10:30 AM to 11:30 AM');
    expect(reply).toContain('Only offer times from this list');
  });

  test('a specific free time says yes', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00', preferredBarber: 'jordan' });
    expect(reply).toContain('Yes, 11 AM');
    expect(reply).toContain('with Jordan');
  });

  test('a taken time says NOT available and gives the closest times', async () => {
    const { handleCheckAvailability } = load({ bookings: [booking(MONDAY, '10:00', 'Sam')] });
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:00', preferredBarber: 'Sam' });
    expect(reply).toContain('10 AM');
    expect(reply).toContain('NOT available with Sam');
    expect(reply).toMatch(/closest open times that day are 9 AM, 9:30 AM or 10:30 AM/);
  });

  test('a long service needs the whole length free', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:30', service: 'Skin Fade' });
    expect(reply).toContain('NOT available');
    expect(reply).toContain("outside opening hours");
  });

  test('a closed day points to the next open day', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: SUNDAY });
    expect(reply).toContain('closed on Sunday');
    expect(reply).toMatch(/next open times are on Monday/);
  });

  test('blocked lunch is respected', async () => {
    const { handleCheckAvailability } = load({ blockRows: [{ repeat: 'weekly', weekdays: [1], start_date: '2020-01-01', end_date: null, start_time: '11:00', end_time: '12:00', team_member: null }] });
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00' });
    expect(reply).toContain("isn't taking bookings then");
  });

  test('unknown team member is called out', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, preferredBarber: 'Chris' });
    expect(reply).toContain('There is no team member called "Chris"');
  });

  test('a shop with no saved hours is open 9 to 6 (what Settings → Hours shows), not closed', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability({ ...BUSINESS, business_hours: {} }, { date: MONDAY });
    expect(reply).toContain('9 AM to 5:30 PM');
  });

  test('bad date asks for YYYY-MM-DD', async () => {
    const { handleCheckAvailability } = load();
    expect(await handleCheckAvailability(BUSINESS, { date: 'next friday' })).toContain('YYYY-MM-DD');
  });
});

describe('checkBeforeBooking', () => {
  test('free time → ok, with service length and the team member\'s real name', async () => {
    const { checkBeforeBooking } = load();
    const r = await checkBeforeBooking(BUSINESS, { date: MONDAY, time: '09:00', service: 'Skin Fade', preferredBarber: 'jordan' });
    expect(r).toEqual({ ok: true, durationMinutes: 60, teamMember: 'Jordan' });
  });

  test('taken time → NOT BOOKED with alternatives', async () => {
    const { checkBeforeBooking } = load({ bookings: [booking(MONDAY, '09:00', 'Sam'), booking(MONDAY, '09:00', 'Jordan')] });
    const r = await checkBeforeBooking(BUSINESS, { date: MONDAY, time: '09:00', service: "Men's Haircut" });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^NOT BOOKED\./);
    expect(r.message).toContain('9:30 AM');
  });

  test('fails open if the check itself errors', async () => {
    const { checkBeforeBooking } = load();
    const svc = require('../../server/availabilityService');
    svc.loadContext.mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await checkBeforeBooking(BUSINESS, { date: MONDAY, time: '09:00' })).toEqual({ ok: true });
  });
});

describe('incompleteBookingMessage', () => {
  const { incompleteBookingMessage } = require('../../server/callTools');
  const full = { name: 'Sarah Willington', customerPhone: '6475550123', service: 'Manicure', date: '2026-11-12', time: '11:00' };

  test('complete booking → null (save it)', () => expect(incompleteBookingMessage(full)).toBeNull());

  test('empty tool call (what the model sent 4 times on a real call) → NOT BOOKED listing every field', () => {
    const msg = incompleteBookingMessage({});
    expect(msg).toMatch(/^NOT BOOKED\./);
    for (const f of ['customerName', 'customerPhone', 'service', 'appointmentDate', 'appointmentTime']) expect(msg).toContain(f);
  });

  test('one missing field is named', () => {
    const msg = incompleteBookingMessage({ ...full, time: '  ' });
    expect(msg).toContain('appointmentTime');
    expect(msg).not.toContain('customerName');
  });
});

describe('lookupService replies', () => {
  const { lookupServiceReply } = require('../../server/callTools');
  const MENU = [
    { name: "Women's Cut & Finish – Stylist", price: 68, duration_minutes: 60 },
    { name: "Women's Cut & Finish – Senior Stylist", price: 83, duration_minutes: 60 },
    { name: "Women's Cut & Finish – Creative Director", price: 105, duration_minutes: 60 },
    { name: "Men's Cut & Finish – Stylist", price: 44, duration_minutes: 30 },
    { name: 'Balayage', price: 220, duration_minutes: 180 },
    { name: 'Permanent Colour – Full Head', price: 115, duration_minutes: 120 },
    { name: 'Permanent Wave (Perm)', price: 175, duration_minutes: 120 },
    { name: 'Highlights / Lowlights – Partial', price: 150, duration_minutes: 120 },
    { name: 'Conditioning Treatment', price: 55, duration_minutes: 30 },
  ];

  test('one match: price and length in words, never "min"', () => {
    const reply = lookupServiceReply(MENU, 'balayage');
    expect(reply).toContain('Balayage is two hundred twenty dollars and takes about three hours.');
    expect(reply).not.toMatch(/\bmins?\b|\d/);
  });

  test('exact name wins', () => {
    const reply = lookupServiceReply(MENU, "Women's Cut & Finish - Senior Stylist");
    expect(reply).toContain('eighty-three dollars and takes about one hour');
    expect(reply).not.toContain('sixty-eight');
  });

  test('several levels: lists each option and asks which', () => {
    const reply = lookupServiceReply(MENU, "women's haircut");
    expect(reply).toContain('3 options');
    expect(reply).toContain('sixty-eight dollars');
    expect(reply).toContain('one hundred five dollars');
    expect(reply).not.toContain("Men's Cut");
    expect(reply).toContain('ask which one');
  });

  test("men's does not match women's", () => {
    const reply = lookupServiceReply(MENU, "men's cut");
    expect(reply).toContain("Men's Cut & Finish – Stylist is forty-four dollars and takes about thirty minutes.");
  });

  test('synonyms and partial words: color, highlights, perm', () => {
    expect(lookupServiceReply(MENU, 'full head color')).toContain('Permanent Colour – Full Head is one hundred fifteen dollars and takes about two hours.');
    expect(lookupServiceReply(MENU, 'highlights')).toContain('Highlights / Lowlights – Partial');
    const perm = lookupServiceReply(MENU, 'a perm');
    expect(perm).toContain('Permanent Wave (Perm) is one hundred seventy-five dollars');
    expect(perm).not.toContain('Colour');
  });

  test('not offered: says so and does not invent a price', () => {
    const reply = lookupServiceReply(MENU, 'eyelash extensions');
    expect(reply).toMatch(/^We don't offer "eyelash extensions"/);
    expect(reply).not.toMatch(/dollars/);
  });

  test('no services and no query', () => {
    expect(lookupServiceReply([], 'cut')).toMatch(/hasn't added its services/);
    expect(lookupServiceReply(MENU, '')).toMatch(/Ask the caller which service/);
  });

  test('missing price or length is not made up', () => {
    expect(lookupServiceReply([{ name: 'Consultation' }], 'consultation')).toContain('no price or length is set');
  });
});

// Real call, Nov 27 2026: after checkAvailability said 10 AM Monday was free with Aiden,
// the model called bookAppointment with {} fourteen times and the caller was never booked.
describe('recovering from empty bookAppointment calls', () => {
  const { fillFromCall, incompleteBookingMessage } = require('../../server/callTools');
  const SLOT = { date: '2026-11-30', time: '10:00', service: "Women's Cut & Finish – Stylist", preferredBarber: 'Aiden Clarke' };

  test('empty call: date, time, service, team member and phone come from the call', () => {
    const data = {};
    fillFromCall(data, SLOT, '+16472937171');
    expect(data).toEqual({ date: '2026-11-30', time: '10:00', service: SLOT.service, preferredBarber: 'Aiden Clarke', customerPhone: '+16472937171' });
  });

  test('explicit arguments win; a different time keeps the confirmed team member out', () => {
    const data = { date: '2026-11-30', time: '14:00', service: 'Balayage', customerPhone: '+14165550100' };
    fillFromCall(data, SLOT, '+16472937171');
    expect(data).toEqual({ date: '2026-11-30', time: '14:00', service: 'Balayage', customerPhone: '+14165550100' });
  });

  test('only the name missing: the reply spells out the arguments to send', () => {
    const data = {};
    const known = fillFromCall(data, SLOT, '+16472937171');
    const msg = incompleteBookingMessage(data, known);
    expect(msg).toMatch(/^NOT BOOKED/);
    expect(msg).toContain('customerName');
    expect(msg).not.toContain('appointmentDate, YYYY');
    expect(msg).toContain('"appointmentDate":"2026-11-30"');
    expect(msg).toContain('"appointmentTime":"10:00"');
    expect(msg).toContain('"preferredBarber":"Aiden Clarke"');
    expect(msg).toContain("<the caller's name>");
    expect(msg).toContain("Don't mention a technical problem");
  });

  test('nothing known: the plain reply', () => {
    expect(incompleteBookingMessage({}, null)).toContain('call bookAppointment again right away with ALL fields');
  });
});

describe('checkAvailability tells the server which time was free', () => {
  test('onAvailable gets the slot only when the time is open', async () => {
    const { handleCheckAvailability } = load({ bookings: [booking(MONDAY, '10:00', 'Sam'), booking(MONDAY, '10:00', 'Jordan')] });
    const seen = [];
    await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00', service: "Men's Haircut", preferredBarber: 'jordan' }, { onAvailable: s => seen.push(s) });
    await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:00' }, { onAvailable: s => seen.push(s) });
    expect(seen).toEqual([{ date: MONDAY, time: '11:00', service: "Men's Haircut", preferredBarber: 'Jordan' }]);
  });

  test('two services in one visit are checked as one longer appointment', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:30', service: "Men's Haircut + Skin Fade" });
    expect(reply).toContain('Yes, 10:30 AM');
    expect(reply).toContain('one hour and thirty minutes');
    const tooLate = await handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00', service: "Men's Haircut + Skin Fade" });
    expect(tooLate).toContain('NOT available'); // Monday closes at 12
  });
});

// Real call, Nov 27: the caller said "Jason Mann", the model called bookAppointment {}
// three times and the booking was saved as "Phone caller (name not given)".
describe('saveCallerDetails fills the name into an empty booking', () => {
  const { fillFromCall, incompleteBookingMessage } = require('../../server/callTools');
  const mem = require('../../server/callMemory');
  const SLOT = { date: '2026-11-27', time: '17:00', service: "Men's Cut & Finish – Senior Stylist", preferredBarber: 'Jason Lee' };

  test('empty booking + saved name + confirmed time → complete booking', async () => {
    await mem.rememberCaller('call-jason', { customerName: 'Jason Mann' });
    await mem.rememberCaller('call-jason', { customerName: 'Jason Mann', specialRequests: 'low fade' });
    const data = {};
    fillFromCall(data, SLOT, '+16472937171', await mem.callerDetails('call-jason'));
    expect(incompleteBookingMessage(data)).toBeNull();
    expect(data).toMatchObject({ name: 'Jason Mann', specialRequests: 'low fade', customerPhone: '+16472937171', date: '2026-11-27', time: '17:00', preferredBarber: 'Jason Lee' });
  });

  test('a name the model did send wins; "none" never overwrites a saved note', async () => {
    await mem.rememberCaller('call-2', { customerName: 'Jay', specialRequests: 'none' });
    const data = { name: 'Jason Mann' };
    fillFromCall(data, SLOT, '+16472937171', await mem.callerDetails('call-2'));
    expect(data.name).toBe('Jason Mann');
    expect(data.specialRequests).toBeUndefined();
  });

  test('the retry reply includes the saved name', async () => {
    await mem.rememberCaller('call-3', { customerName: 'Jason Mann' });
    const data = {};
    const known = fillFromCall(data, null, '+16472937171', await mem.callerDetails('call-3'));
    const msg = incompleteBookingMessage(data, known);
    expect(msg).toContain('"customerName":"Jason Mann"');
  });
});

describe('bookedMessage', () => {
  const { bookedMessage } = require('../../server/callTools');
  const booking = { name: 'Sammy Vaghefi', service: "Men's Cut & Finish – Senior Stylist", preferredBarber: 'Jason Lee', date: '2026-11-30', time: '15:30' };

  test('spells out what was booked and tells the AI to stop and wrap up', () => {
    const m = bookedMessage(booking, 'America/Toronto');
    expect(m).toMatch(/^BOOKED\./);
    expect(m).toContain("Men's Cut & Finish – Senior Stylist with Jason Lee on Monday, November 30 at 3:30 PM for Sammy Vaghefi.");
    expect(m).toMatch(/confirmation text was sent/);
    expect(m).toMatch(/Do NOT call bookAppointment again/);
    expect(m).toMatch(/say goodbye/);
  });

  test('repeat call says it was already booked; no text mention when SMS failed', () => {
    const m = bookedMessage(booking, 'America/Toronto', { repeat: true, smsSent: false });
    expect(m).toMatch(/^ALREADY BOOKED/);
    expect(m).not.toMatch(/confirmation text/);
    expect(m).toMatch(/Do NOT call bookAppointment again/);
  });

  test('works with missing pieces', () => {
    expect(bookedMessage({ date: '2026-11-30', time: '9:00' }, 'America/Toronto')).toContain('the appointment on Monday, November 30 at 9 AM.');
  });
});

describe('replies that keep the booking on track', () => {
  const { lookupServiceReply, fillFromCall } = require('../../server/callTools');
  const services = [
    { name: "Men's Cut & Finish – Stylist", price: 44, duration_minutes: 30 },
    { name: "Men's Cut & Finish – Senior Stylist", price: 52, duration_minutes: 30 },
  ];

  test('price replies: prices only when the caller asked, then exactly', () => {
    const levels = lookupServiceReply(services, "men's haircut");
    expect(levels).toMatch(/fifty-two dollars[\s\S]*option names[\s\S]*Don't say the prices unless the caller asked about price[\s\S]*never rounded/);
    expect(levels).not.toMatch(/with their exact prices/);
    expect(lookupServiceReply(services, 'senior stylist cut')).toMatch(/Only say the price if the caller asked about price[\s\S]*never rounded/);
  });

  test('an empty bookAppointment is complete once the picked time was checked and the caller saved', () => {
    const slot = { date: '2026-11-28', time: '11:00', service: "Men's Cut & Finish – Senior Stylist", preferredBarber: 'Jason Lee' };
    const booking = {};
    fillFromCall(booking, slot, null, { name: 'Dave Smith', phone: '+14165550199' });
    expect(booking).toMatchObject({ name: 'Dave Smith', customerPhone: '+14165550199', date: '2026-11-28', time: '11:00', service: slot.service, preferredBarber: 'Jason Lee' });
  });
});

describe('identifyCaller replies (returning callers)', () => {
  const { identifyCallerReply } = require('../../server/callTools');
  test('one returning client: ask by first name, never the last name or anything on file', () => {
    const r = identifyCallerReply({ kind: 'one', name: 'Sarah Lee' });
    expect(r).toContain('"Am I speaking with Sarah?"');
    expect(r).toContain('customerName "Sarah Lee"');
    expect(r).toMatch(/Never say their last name or anything else/);
  });
  test('shared phone: no names at all', () => {
    const r = identifyCallerReply({ kind: 'several', count: 2 });
    expect(r).toMatch(/Don't say any names/);
    expect(r).toMatch(/Ask who the appointment is for/);
  });
  test('hidden number, lookup failed, or new: treat as a new caller', () => {
    for (const kind of ['hidden', 'unknown', 'new']) expect(identifyCallerReply({ kind })).toMatch(/new caller/);
    expect(identifyCallerReply(null)).toMatch(/new caller/);
  });
});

describe('identifyCaller with a last visit', () => {
  const { identifyCallerReply } = require('../../server/callTools');
  const r = identifyCallerReply({ kind: 'one', name: 'Daniel Okafor', lastVisit: { service: "Men's Cut & Finish – Senior Stylist", teamMember: 'Jason Lee' } });
  test('offered once, after they confirm, with the exact names to book', () => {
    expect(r).toMatch(/Only once they've confirmed[\s\S]*offer it once/);
    expect(r).toContain('"Would you like the same as last time, a Men\'s Cut and Finish, Senior Stylist with Jason Lee?"');
    expect(r).toContain('use service "Men\'s Cut & Finish – Senior Stylist" and preferredBarber "Jason Lee"');
  });
  test('the on-file answer is only the last visit; no date, price or notes', () => {
    expect(r).toMatch(/tell them only "Last time you had/);
    expect(r).toMatch(/Never say the date of that visit, what they paid, any notes, or any other visit/);
    expect(r).toMatch(/except their last visit as described below/);
  });
  test('without a last visit nothing about visits is allowed', () => {
    const plain = identifyCallerReply({ kind: 'one', name: 'Daniel Okafor' });
    expect(plain).not.toMatch(/last visit|same as last time/i);
  });
});

test('whole-day check with a team member who does not do the service says so (not "no open times")', async () => {
  jest.resetModules();
  const availability = require('../../server/availabilityService');
  const spy = jest.spyOn(availability, 'getDayAvailability').mockResolvedValue({ closed: false, slots: [], duration: 30, team: [{ name: 'Jason Lee', role: 'Senior Stylist' }, { name: 'Priya Shah', role: 'Senior Stylist' }] });
  const { handleCheckAvailability } = require('../../server/callTools');
  const business = { timezone: 'America/Toronto', team_members: [{ name: 'Marco Bellini', role: 'Creative Director' }, { name: 'Jason Lee', role: 'Senior Stylist' }, { name: 'Priya Shah', role: 'Senior Stylist' }] };
  const r = await handleCheckAvailability(business, { date: '2026-12-09', service: "Men's Cut & Finish – Senior Stylist", preferredBarber: 'Marco Bellini' });
  expect(r).toContain("Marco Bellini doesn't do Men's Cut & Finish – Senior Stylist.");
  expect(r).not.toMatch(/no open times/);
  spy.mockRestore();
});
