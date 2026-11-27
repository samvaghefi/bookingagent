'use strict';

// "Who does this" per service, and what the AI hears when a caller picks someone.
// Based on a real call: Sofia (Stylist) was busy at 10 AM, the AI never said Aiden
// (the other Stylist) was free, and it read out the whole team.

const { DateTime } = require('luxon');
const TZ = 'America/Toronto';
let MONDAY = DateTime.now().setZone(TZ).plus({ days: 7 });
while (MONDAY.weekday !== 1) MONDAY = MONDAY.plus({ days: 1 });
MONDAY = MONDAY.toISODate();

const TEAM = [
  { name: 'Daniela Moreno', role: 'Creative Director' },
  { name: 'Priya Shah', role: 'Senior Stylist' },
  { name: 'Sofia Petrov', role: 'Stylist' },
  { name: 'Aiden Clarke', role: 'Stylist' },
];
const BUSINESS = { id: 'framar', timezone: TZ, team_members: TEAM, business_hours: { monday: { open: '09:30', close: '16:00', closed: false } } };
const SERVICES = [
  { name: "Women's Cut & Finish – Stylist", duration_minutes: 60, staff_roles: ['Stylist'] },
  { name: "Women's Cut & Finish – Creative Director", duration_minutes: 60, staff_roles: ['Creative Director'] },
  { name: 'Balayage', duration_minutes: 180 },
  { name: 'Permanent Colour – Regrowth', duration_minutes: 90, staff_roles: ['Senior Stylist'], staff_members: ['Aiden Clarke'] },
];
const booking = (time, member, dur = 60) => ({ id: time + member, appointment_date: MONDAY, appointment_time: `${time}:00`, duration_minutes: dur, preferred_barber: member, status: 'confirmed' });

function load(bookings = []) {
  jest.resetModules();
  jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
  const svc = require('../../server/availabilityService');
  jest.spyOn(svc, 'loadContext').mockImplementation(async business => ({
    business, tz: TZ, members: svc.normalizeMembers(business), services: SERVICES, bookings, blockRows: [], google: [],
  }));
  return { svc, tools: require('../../server/callTools') };
}

describe('eligibleMembers', () => {
  const { eligibleMembers } = require('../../server/availabilityService');
  test('by role', () => expect(eligibleMembers(SERVICES, "Women's Cut & Finish – Stylist", TEAM)).toEqual(['sofia petrov', 'aiden clarke']));
  test('no setting → anyone', () => expect(eligibleMembers(SERVICES, 'Balayage', TEAM)).toBeNull());
  test('roles or people', () => expect(eligibleMembers(SERVICES, 'Permanent Colour – Regrowth', TEAM)).toEqual(['priya shah', 'aiden clarke']));
  test('several services: must do all of them', () => {
    expect(eligibleMembers(SERVICES, "Women's Cut & Finish – Stylist + Permanent Colour – Regrowth", TEAM)).toEqual(['aiden clarke']);
  });
  test('a setting that matches nobody is ignored (never blocks the shop)', () => {
    expect(eligibleMembers([{ name: 'X', staff_roles: ['Colourist'] }], 'X', TEAM)).toBeNull();
  });
});

describe('what the AI hears', () => {
  test('requested stylist busy → names the other free stylist, then her next times', async () => {
    const { tools } = load([booking('10:00', 'Sofia Petrov')]);
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:00', service: "Women's Cut & Finish – Stylist", preferredBarber: 'Sofia' });
    expect(reply).toContain('NOT available with Sofia Petrov');
    expect(reply).toContain('Free at 10 AM for this service instead: Aiden Clarke (Stylist)');
    expect(reply).not.toContain('Daniela');
    expect(reply).not.toContain('Priya');
  });

  test('free time, no preference → only qualified, free people', async () => {
    const { tools } = load([booking('10:00', 'Sofia Petrov')]);
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:00', service: "Women's Cut & Finish – Stylist" });
    expect(reply).toContain('Yes, 10 AM');
    expect(reply).toContain('Aiden Clarke');
    for (const n of ['Sofia', 'Daniela', 'Priya']) expect(reply).not.toContain(n);
  });

  test('two qualified people free → both offered', async () => {
    const { tools } = load();
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00', service: "Women's Cut & Finish – Stylist" });
    expect(reply).toContain('Free for this service then: Sofia Petrov (Stylist) or Aiden Clarke (Stylist)');
  });

  test("asking for someone who doesn't do the service", async () => {
    const { tools } = load();
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, time: '11:00', service: "Women's Cut & Finish – Stylist", preferredBarber: 'Daniela' });
    expect(reply).toContain("Daniela Moreno doesn't do Women's Cut & Finish – Stylist");
    expect(reply).toContain('Team members who do this service: Sofia Petrov (Stylist), Aiden Clarke (Stylist)');
    expect(reply).toContain('lookupService');
  });

  test('all qualified people busy → not available, even though others are free', async () => {
    const { tools } = load([booking('10:00', 'Sofia Petrov'), booking('10:00', 'Aiden Clarke')]);
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, time: '10:00', service: "Women's Cut & Finish – Stylist" });
    expect(reply).toContain('NOT available');
  });

  test('day overview names only who does the service', async () => {
    const { tools } = load();
    const reply = await tools.handleCheckAvailability(BUSINESS, { date: MONDAY, service: "Women's Cut & Finish – Creative Director" });
    expect(reply).toContain('Only Daniela Moreno (Creative Director) does this service.');
    expect(reply).not.toContain('Sofia');
  });

  test('booking re-check refuses someone who does not do the service', async () => {
    const { tools } = load();
    const r = await tools.checkBeforeBooking(BUSINESS, { date: MONDAY, time: '11:00', service: "Women's Cut & Finish – Stylist", preferredBarber: 'Daniela Moreno' });
    expect(r.ok).toBe(false);
  });
});

describe('cleanList', () => {
  const { cleanList } = require('../../server/serviceMenu');
  test('trims, drops empties and duplicates; empty → null (everyone)', () => {
    expect(cleanList([' Stylist ', 'stylist', '', 'Senior Stylist'])).toEqual(['Stylist', 'Senior Stylist']);
    expect(cleanList([])).toBeNull();
    expect(cleanList('Stylist')).toBeNull();
  });
});
