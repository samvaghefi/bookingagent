'use strict';

// Editing a booking: the new slot is checked without the booking itself, the AI's
// availability uses the edited length, and the customer text reads well.
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
const availability = require('../../server/availabilityService');
const { rescheduleMessage } = require('../../server/notificationService');

const business = {
  id: 'biz', timezone: 'America/Toronto',
  team_members: [{ name: 'Priya Shah' }, { name: 'Jason Lee' }],
  business_hours: Object.fromEntries(availability.DAY_KEYS.map(k => [k, { open: '09:00', close: '18:00', closed: false }])),
};
const DATE = '2099-06-01';
const booking = (id, time, duration, member, name) => ({
  id, customer_name: name, appointment_date: DATE, appointment_time: time + ':00',
  duration_minutes: duration, preferred_barber: member, service_ids: ['Colour'], status: 'confirmed',
});

function mockContext(bookings) {
  jest.spyOn(availability, 'loadContext').mockImplementation(async () => ({
    business, tz: business.timezone, members: availability.normalizeMembers(business),
    services: [{ name: 'Colour', duration_minutes: 120 }, { name: 'Cut', duration_minutes: 30 }],
    bookings, blockRows: [], google: [],
  }));
}
afterEach(() => jest.restoreAllMocks());

test('making a booking longer into the next one of the same team member is a clash, with detail', async () => {
  mockContext([booking('a', '10:00', 120, 'Priya Shah', 'Jane Doe'), booking('b', '12:00', 60, 'Priya Shah', 'Ali Khan')]);
  const r = await availability.checkEdit(business, 'a', { date: DATE, time: '10:00', duration: 180, service: ['Colour'], teamMember: 'Priya Shah' });
  expect(r.available).toBe(false);
  expect(r.reason).toBe('member_busy');
  expect(r.conflict).toEqual({ type: 'booking', name: 'Ali Khan', start: '12:00' });
});

test('the booking never clashes with its own old time', async () => {
  mockContext([booking('a', '10:00', 120, 'Priya Shah', 'Jane Doe')]);
  const r = await availability.checkEdit(business, 'a', { date: DATE, time: '10:30', duration: 150, service: ['Colour', 'Cut'], teamMember: 'Priya Shah' });
  expect(r.available).toBe(true);
});

test('past the closing time is outside hours', async () => {
  mockContext([]);
  const r = await availability.checkEdit(business, 'a', { date: DATE, time: '16:00', duration: 180, service: ['Colour'], teamMember: 'Jason Lee' });
  expect(r).toMatchObject({ available: false, reason: 'outside_hours' });
});

test('after the shop lengthens a booking, the AI no longer offers that team member the extra time', () => {
  const ctx = {
    business, tz: business.timezone, members: availability.normalizeMembers(business), services: [], blockRows: [], google: [],
    bookings: [booking('a', '10:00', 210, 'Priya Shah', 'Jane Doe')], // was 2h, now 3h30
  };
  const day = availability.computeDay({ ...availability.dayInputs(ctx, DATE), duration: 30, teamMember: 'Priya Shah', at: 12 * 60 + 30 });
  expect(day.check).toMatchObject({ available: false, reason: 'member_busy' });
  const free = availability.computeDay({ ...availability.dayInputs(ctx, DATE), duration: 30, teamMember: 'Priya Shah', at: 13 * 60 + 30 });
  expect(free.check.available).toBe(true);
});

test('overlapping bookings the shop made keep the AI away from both', () => {
  const ctx = {
    business, tz: business.timezone, members: availability.normalizeMembers(business), services: [], blockRows: [], google: [],
    bookings: [booking('a', '10:00', 180, 'Priya Shah', 'Jane'), booking('b', '12:00', 60, 'Priya Shah', 'Ali')],
  };
  const day = availability.computeDay({ ...availability.dayInputs(ctx, DATE), duration: 30, teamMember: 'Priya Shah', at: 12 * 60 + 30 });
  expect(day.check.available).toBe(false);
});

test('customer text', () => {
  const msg = rescheduleMessage({ name: 'Framar Salon' }, {
    customer_name: 'Jane Doe', service_ids: ['Colour', 'Cut'], preferred_barber: 'Priya Shah',
    appointment_date: '2026-12-04', appointment_time: '14:00:00', duration_minutes: 210,
  });
  expect(msg).toBe('Hi Jane, your appointment at Framar Salon has been changed: Colour + Cut with Priya Shah on Friday, December 4 at 2PM (about 3 hours 30 minutes). Call or text us at this number with any questions.');
});

test('checkSlot withMembers: lists who is busy and who is free, with the chosen member\'s clash', async () => {
  mockContext([booking('a', '10:00', 120, 'Priya Shah', 'Jane Doe')]);
  const r = await availability.checkSlot(business, { date: DATE, time: '11:00', service: 'Cut', teamMember: 'Priya Shah', withMembers: true });
  expect(r).toMatchObject({ available: false, reason: 'member_busy' });
  expect(r.conflict).toEqual({ type: 'booking', name: 'Jane Doe', start: '10:00' });
  expect(r.members).toEqual([
    { name: 'Priya Shah', role: '', canDo: true, conflict: { type: 'booking', name: 'Jane Doe', start: '10:00' } },
    { name: 'Jason Lee', role: '', canDo: true, conflict: null },
  ]);
  expect(r.othersFree).toEqual(['Jason Lee']);
});

test('checkSlot without withMembers is unchanged (the AI path)', async () => {
  mockContext([]);
  const r = await availability.checkSlot(business, { date: DATE, time: '11:00', service: 'Cut' });
  expect(r.available).toBe(true);
  expect(r.members).toBeUndefined();
});
