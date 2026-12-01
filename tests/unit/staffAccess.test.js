'use strict';

// Team member sessions may call only the routes in STAFF_ROUTES (deny by default).
const { isStaffAllowed, planAllowsStaff } = require('../../server/staffAccess');

const ALLOWED = [
  'GET /api/business', 'GET /api/services', 'GET /api/bookings', 'POST /api/bookings', 'GET /api/bookings/check',
  'PUT /api/bookings/b1', 'POST /api/bookings/b1/cancel', 'POST /api/bookings/b1/status',
  'GET /api/bookings/b1/assign-options', 'POST /api/bookings/b1/assign',
  'GET /api/clients', 'GET /api/clients/c1',
  'GET /api/queue', 'POST /api/queue/q1/serve', 'POST /api/queue/q1/no-show',
];

// Every other dashboard route in the app (keep in sync when adding routes)
const DENIED = [
  'DELETE /api/business/logo', 'POST /api/business/logo', 'PUT /api/business', 'PUT /api/business/recording', 'PUT /api/business/slug',
  'DELETE /api/calendar/blocks/x', 'DELETE /api/calendar/connection', 'GET /api/calendar/blocks', 'GET /api/calendar/status',
  'GET /api/calendar/week', 'POST /api/calendar/blocks', 'POST /api/calendar/connect', 'PUT /api/calendar/blocks/x',
  'DELETE /api/clients/c1', 'POST /api/clients', 'PUT /api/clients/c1',
  'DELETE /api/services/s1', 'POST /api/services', 'PUT /api/services/s1', 'PUT /api/services/replace',
  'GET /api/team/logins', 'PUT /api/team/logins', 'DELETE /api/team/logins/x',
  'GET /api/analytics', 'GET /api/billing', 'POST /api/billing/cancel', 'POST /api/billing/change-plan',
  'GET /api/export/bookings', 'GET /api/export/clients',
  'GET /api/queue/qr', 'POST /api/queue/q1/notify', 'POST /api/queue/q1/remove',
  'POST /api/auth/change-password',
  'POST /api/bookings/b1/no-show', 'POST /api/bookings/b1/waive-deposit',
  'GET /api/payments/status', 'POST /api/payments/connect', 'POST /api/payments/stripe-dashboard', 'POST /api/bookings/b1/refund',
  // tricks
  'DELETE /api/bookings', 'PUT /api/bookings', 'PUT /api/bookings/b1/status', 'DELETE /api/bookings/b1', 'GET /api/bookings/b1/cancel/x', 'GET /api/clients/c1/export',
  'POST /api/bookings/b1/status/../../billing/cancel', 'GET /api/businessx', 'POST /onboarding/complete', 'POST /api/onboarding/complete',
];

test.each(ALLOWED)('staff may: %s', r => {
  const [m, p] = r.split(' ');
  expect(isStaffAllowed(m, p)).toBe(true);
});

test.each(DENIED)('staff may not: %s', r => {
  const [m, p] = r.split(' ');
  expect(isStaffAllowed(m, p)).toBe(false);
});

test('only Starter and Pro', () => {
  expect(planAllowsStaff('starter')).toBe(true);
  expect(planAllowsStaff('Pro')).toBe(true);
  expect(planAllowsStaff('solo')).toBe(false);
  expect(planAllowsStaff(undefined)).toBe(false);
});
