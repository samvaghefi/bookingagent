'use strict';

/**
 * Team member sign-ins (staff_accounts). A team member signs in with the email and
 * password the shop owner set in Settings → Team, and sees Bookings, Walk-ins and
 * Clients only.
 *
 * DENY BY DEFAULT: a staff session may call only the routes listed in STAFF_ROUTES.
 * Every other /api route (settings, billing, services, team, exports, their own
 * password, ...) answers 403, including routes added later.
 */

const jwt = require('jsonwebtoken');

const STAFF_PLANS = ['starter', 'pro'];
const planAllowsStaff = plan => STAFF_PLANS.includes(String(plan || '').toLowerCase());

const ID = '[^/]+';
const STAFF_ROUTES = [
  ['GET',  '/api/business'],                       // shop name, team, hours, time zone
  ['GET',  '/api/services'],                       // menu for "Add booking"
  ['GET',  '/api/bookings'],                       // whole shop schedule
  ['POST', '/api/bookings'],                       // add a booking
  ['GET',  '/api/bookings/check'],                 // "Add a booking": is this time free, who is
  ['PUT',  `/api/bookings/${ID}`],                 // edit: time, length, services, team member, notes
  ['POST', `/api/bookings/${ID}/cancel`],
  ['POST', `/api/bookings/${ID}/status`],          // completed / no-show / undo / restore
  ['GET',  `/api/bookings/${ID}/assign-options`],
  ['POST', `/api/bookings/${ID}/assign`],          // assign / reassign team member
  ['GET',  '/api/clients'],                        // view only
  ['GET',  `/api/clients/${ID}`],
  ['GET',  '/api/queue'],
  ['POST', `/api/queue/${ID}/serve`],
  ['POST', `/api/queue/${ID}/no-show`],
].map(([method, path]) => ({ method, re: new RegExp(`^${path}/?$`) }));

function isStaffAllowed(method, path) {
  const m = String(method || '').toUpperCase();
  return STAFF_ROUTES.some(r => r.method === m && r.re.test(path));
}

// Changing the password ends sessions signed in with the old one
const passwordVersion = staff => new Date(staff.password_changed_at).getTime();

function staffToken(staff) {
  return jwt.sign(
    { businessId: staff.business_id, staffId: staff.id, role: 'staff', pwv: passwordVersion(staff) },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

module.exports = { STAFF_PLANS, STAFF_ROUTES, planAllowsStaff, isStaffAllowed, passwordVersion, staffToken };
