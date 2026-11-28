'use strict';

// memberConflict(): what stops a team member from taking a booking's time
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
const { memberConflict } = require('../../server/availabilityService');

const inputs = {
  bookings: [
    { start: 600, end: 660, member: 'Priya Shah', name: 'Jane Doe' },
    { start: 600, end: 660, member: null, name: 'No preference' },
  ],
  blocks: [
    { start: 720, end: 780, member: 'Jason Lee', note: 'Lunch' },
    { start: 0, end: 1440, member: null, note: 'Shop closed' },
  ],
  busy: [{ start: 840, end: 900, member: 'Aiden Clarke' }],
};

test('free when nothing of theirs overlaps', () => {
  expect(memberConflict(inputs, 'Sofia Petrov', 600, 660)).toBeNull();
  expect(memberConflict(inputs, 'Priya Shah', 660, 720)).toBeNull(); // back-to-back is fine
});

test('their own booking', () => {
  expect(memberConflict(inputs, 'priya shah', 630, 690)).toEqual({ type: 'booking', name: 'Jane Doe', start: '10:00' });
});

test('their blocked time; shop-wide blocks and no-preference bookings are ignored', () => {
  expect(memberConflict(inputs, 'Jason Lee', 750, 800)).toEqual({ type: 'blocked', note: 'Lunch' });
  expect(memberConflict(inputs, 'Jason Lee', 600, 660)).toBeNull();
});

test('busy on their Google Calendar', () => {
  expect(memberConflict(inputs, 'Aiden Clarke', 870, 930)).toEqual({ type: 'calendar' });
});
