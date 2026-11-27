'use strict';

const mem = require('../../server/callMemory');
const { splitServiceNames } = require('../../server/serviceMenu');

test('remembers the last free slot per call', () => {
  mem.rememberAvailable('call-1', { date: '2026-11-30', time: '10:00', service: 'Cut' });
  mem.rememberAvailable('call-2', { date: '2026-12-01', time: '09:30' });
  expect(mem.confirmedSlot('call-1')).toEqual({ date: '2026-11-30', time: '10:00', service: 'Cut', preferredBarber: null });
  expect(mem.confirmedSlot('call-2').date).toBe('2026-12-01');
  expect(mem.confirmedSlot('call-3')).toBeNull();
});

test('needs a date and a time', () => {
  mem.rememberAvailable('call-4', { date: '2026-11-30' });
  expect(mem.confirmedSlot('call-4')).toBeNull();
});

test('counts failed booking attempts per call', () => {
  expect(mem.countFailedBooking('call-5')).toBe(1);
  expect(mem.countFailedBooking('call-5')).toBe(2);
  expect(mem.countFailedBooking('call-6')).toBe(1);
});

test('no call id: nothing stored', () => {
  mem.rememberAvailable(undefined, { date: '2026-11-30', time: '10:00' });
  expect(mem.confirmedSlot(undefined)).toBeNull();
});

test('old calls expire after 2 hours', () => {
  mem.rememberAvailable('old', { date: '2026-11-30', time: '10:00' });
  mem._calls.get('old').at -= 3 * 60 * 60 * 1000;
  mem.confirmedSlot('new'); // any access sweeps expired entries
  expect(mem._calls.has('old')).toBe(false);
});

test('splitServiceNames: " + " joins several services', () => {
  expect(splitServiceNames("Women's Cut & Finish – Stylist + Permanent Colour – Regrowth")).toEqual(["Women's Cut & Finish – Stylist", 'Permanent Colour – Regrowth']);
  expect(splitServiceNames(['A + B', 'C'])).toEqual(['A', 'B', 'C']);
  expect(splitServiceNames('Hi/Low+lights')).toEqual(['Hi/Low+lights']);
  expect(splitServiceNames(null)).toEqual([]);
});
