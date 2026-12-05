'use strict';

/**
 * Every Bimbly feature, which plan has it, and who in the shop can use it
 * (owner vs team member). Shown in the admin console → Features tab.
 *
 * KEEP THIS CURRENT. Whenever a feature ships, changes, is removed or a
 * customer-facing bug is fixed:
 *   - add / edit / remove the row in FEATURES
 *   - add a line at the TOP of CHANGES (date, what changed, commit)
 *
 * tests/unit/featureMatrix.test.js keeps it honest:
 *   - every dashboard /api route must be listed in some row's `routes`
 *     (add a route without listing it here and the test fails)
 *   - a row's `team` value must match server/staffAccess.js (team 'yes' = all its
 *     routes are allowed for team members, 'no' = none, 'part' = some)
 *   - plan-limited rows name the code that limits them (`gate`)
 *
 * Values for owner / team:
 *   yes  = can do it          no = can't
 *   part = can do some of it (say what in `note`)
 *   auto = Bimbly does it by itself, nobody has to do anything
 *   na   = doesn't apply
 * plans: which plans have it (default: all). `planText` overrides a cell's text
 * (e.g. team size).
 */

const { STAFF_PLANS } = require('./staffAccess');
const { PLAN_ORDER, PLAN_INFO, teamLimit } = require('../dashboard/plans');

const ALL = PLAN_ORDER;
const teamSize = plan => {
  const n = teamLimit(plan);
  return n === Infinity ? 'Unlimited' : n === 1 ? '1' : `Up to ${n}`;
};

const FEATURES = [
  // ── AI receptionist ────────────────────────────────────────────
  { area: 'AI receptionist', feature: 'Answers every call, day and night, and books into the schedule', owner: 'auto', team: 'auto', note: 'No call limit on any plan.' },
  { area: 'AI receptionist', feature: 'Checks live availability before offering a time; never double-books', owner: 'auto', team: 'auto', note: 'Hours, each team member\'s bookings, blocked time and Google Calendar busy times.' },
  { area: 'AI receptionist', feature: 'Callers can ask for a team member or "anyone"; only offers people who do that service', owner: 'auto', team: 'auto' },
  { area: 'AI receptionist', feature: 'Tells callers prices and lengths from the shop\'s menu', owner: 'auto', team: 'auto', note: 'Only when the caller asks.' },
  { area: 'AI receptionist', feature: 'Several services in one visit (lengths added up)', owner: 'auto', team: 'auto' },
  { area: 'AI receptionist', feature: 'Hangs up after saying goodbye, and on silent lines', owner: 'auto', team: 'auto' },
  { area: 'AI receptionist', feature: 'Recognises returning callers by caller ID ("Am I speaking with Sarah?") and books them under the name on file', owner: 'auto', team: 'auto', note: 'First name only. Shared phones: asks who it\'s for. Hidden numbers and new callers: asked for their name as usual.' },
  { area: 'AI receptionist', feature: 'Offers returning callers "the same as last time?" (service and team member of their last visit)', owner: 'auto', team: 'auto', note: 'Offered once, after they confirm who they are. Never the date, price or notes. A team member who left or no longer does that service is left out.' },
  { area: 'AI receptionist', feature: 'Turn call recording on or off', owner: 'yes', team: 'no', routes: ['PUT /api/business/recording'] },

  // ── Bookings ───────────────────────────────────────────────────
  { area: 'Bookings', feature: 'See the whole shop\'s schedule (list or by team member)', owner: 'yes', team: 'yes', routes: ['GET /api/bookings', 'GET /api/business'] },
  { area: 'Bookings', feature: 'Add a booking, with client lookup and live clash warnings ("Book anyway")', owner: 'yes', team: 'yes', routes: ['POST /api/bookings', 'GET /api/bookings/check', 'GET /api/services'], note: 'A team member\'s bookings are always "added by" them; the owner can pick anyone.' },
  { area: 'Bookings', feature: 'Edit a booking: time, length, services, team member, notes', owner: 'yes', team: 'yes', routes: ['PUT /api/bookings/:id'], note: 'Can text the customer the new time.' },
  { area: 'Bookings', feature: 'Assign or reassign a team member', owner: 'yes', team: 'yes', routes: ['GET /api/bookings/:id/assign-options', 'POST /api/bookings/:id/assign'] },
  { area: 'Bookings', feature: 'Cancel or restore a booking', owner: 'yes', team: 'yes', routes: ['POST /api/bookings/:id/cancel'], note: 'Can text the customer that it was cancelled.' },
  { area: 'Bookings', feature: 'Mark completed or no-show (and undo)', owner: 'yes', team: 'yes', routes: ['POST /api/bookings/:id/status'] },

  // ── Booking page & payments ────────────────────────────────────
  { area: 'Booking page & payments', feature: 'Online booking page (link for Google Maps and Instagram)', owner: 'auto', team: 'auto', note: 'Uses the same availability as the AI.' },
  { area: 'Booking page & payments', feature: 'Change the booking page link', owner: 'yes', team: 'no', routes: ['PUT /api/business/slug'] },
  { area: 'Booking page & payments', feature: 'Your logo on the booking page', plans: ['starter', 'pro'], owner: 'yes', team: 'no', routes: ['POST /api/business/logo', 'DELETE /api/business/logo'], gate: { file: 'server/logoRoutes.js', pattern: /plan === 'solo'/ } },
  { area: 'Booking page & payments', feature: '"Powered by Bimbly" shown on the booking page', owner: 'auto', team: 'auto', note: 'On every plan. Not advertised as a plan feature.' },
  { area: 'Booking page & payments', feature: 'Booking Terms, Privacy and Cookies pages for customers', owner: 'auto', team: 'auto' },
  { area: 'Booking page & payments', feature: 'Connect Stripe to take payments (pay online, prepay to book, sales tax)', owner: 'yes', team: 'no', routes: ['GET /api/payments/status', 'POST /api/payments/connect', 'POST /api/payments/stripe-dashboard'], note: 'Money goes straight to the shop; Bimbly takes no cut.' },
  { area: 'Booking page & payments', feature: 'Charge or waive a no-show deposit', owner: 'yes', team: 'no', routes: ['POST /api/bookings/:id/no-show', 'POST /api/bookings/:id/waive-deposit'] },
  { area: 'Booking page & payments', feature: 'Refund an online payment', owner: 'yes', team: 'no', routes: ['POST /api/bookings/:id/refund'] },

  // ── Walk-ins ───────────────────────────────────────────────────
  { area: 'Walk-ins', feature: 'Turn on the walk-in line and get the QR code', owner: 'yes', team: 'no', routes: ['GET /api/queue/qr'] },
  { area: 'Walk-ins', feature: 'Check-in form from the QR code: pick services from the menu and, optionally, a team member', owner: 'auto', team: 'auto', note: 'Shop logo and address at the top. Services: one or more, required (a shop with no menu skips it). Team member: only people who do every service picked, or "No preference".' },
  { area: 'Walk-ins', feature: 'See who is waiting', owner: 'yes', team: 'yes', routes: ['GET /api/queue'] },
  { area: 'Walk-ins', feature: 'Mark a walk-in served or no-show', owner: 'yes', team: 'yes', routes: ['POST /api/queue/:id/serve', 'POST /api/queue/:id/no-show'] },
  { area: 'Walk-ins', feature: 'Text "you\'re up next" (Notify)', owner: 'yes', team: 'no', routes: ['POST /api/queue/:id/notify'] },
  { area: 'Walk-ins', feature: '"You\'re in line" text with a live "your place in line" page for the customer', owner: 'auto', team: 'auto', note: 'Sent when they check in; the check-in form opens the page too. Shop name, address and logo; everyone in line as first name + last initial, their own row highlighted; view only. Refreshes every 15 seconds.' },
  { area: 'Walk-ins', feature: 'Remove someone from the line', owner: 'yes', team: 'no', routes: ['POST /api/queue/:id/remove'] },

  // ── Clients ────────────────────────────────────────────────────
  { area: 'Clients', feature: 'Client list built automatically from calls, online and walk-ins', owner: 'auto', team: 'auto' },
  { area: 'Clients', feature: 'Every booking marked new or returning customer from the shop\'s own records (past visit by the same phone and name)', owner: 'auto', team: 'auto', note: 'Shown in the new-booking email/text and the Google Calendar event. Cancelled, no-show and upcoming bookings don\'t count; shared phones are told apart by name; hidden numbers count as new.' },
  { area: 'Clients', feature: 'See clients and their visit history', owner: 'yes', team: 'yes', routes: ['GET /api/clients', 'GET /api/clients/:id'] },
  { area: 'Clients', feature: 'Add, edit or delete clients', owner: 'yes', team: 'no', routes: ['POST /api/clients', 'PUT /api/clients/:id', 'DELETE /api/clients/:id'] },
  { area: 'Clients', feature: 'Download bookings and client list (CSV)', plans: ['starter', 'pro'], owner: 'yes', team: 'no', routes: ['GET /api/export/bookings', 'GET /api/export/clients'], gate: { file: 'server/exportRoutes.js', pattern: /plan === 'solo'/ } },

  // ── Texts & calendar ───────────────────────────────────────────
  { area: 'Texts & calendar', feature: 'Text confirmations and reminders to customers', owner: 'auto', team: 'auto' },
  { area: 'Texts & calendar', feature: 'Connect Google Calendar (bookings show there; busy times block the AI)', owner: 'yes', team: 'no', routes: ['GET /api/calendar/status', 'POST /api/calendar/connect', 'DELETE /api/calendar/connection', 'GET /api/calendar/week'] },
  { area: 'Texts & calendar', feature: 'Block time off (one time or weekly, whole shop or one person)', owner: 'yes', team: 'no', routes: ['GET /api/calendar/blocks', 'POST /api/calendar/blocks', 'PUT /api/calendar/blocks/:id', 'DELETE /api/calendar/blocks/:id'] },

  // ── Shop setup ─────────────────────────────────────────────────
  { area: 'Shop setup', feature: 'Home page: numbers at a glance (busiest days, popular services, revenue estimate)', owner: 'yes', team: 'no', routes: ['GET /api/analytics'] },
  { area: 'Shop setup', feature: 'Business details, opening hours, AI receptionist name, deposits and walk-in settings', owner: 'yes', team: 'no', routes: ['PUT /api/business'] },
  { area: 'Shop setup', feature: 'Service menu: prices, lengths, categories, who does each service', owner: 'yes', team: 'no', routes: ['POST /api/services', 'PUT /api/services/:id', 'PUT /api/services/replace', 'DELETE /api/services/:id'], note: 'Team members see the menu only when adding a booking.' },
  { area: 'Shop setup', feature: 'Setup wizard', owner: 'yes', team: 'no', routes: ['POST /api/onboarding/complete'] },

  // ── Team ───────────────────────────────────────────────────────
  { area: 'Team', feature: 'Team members, each with their own calendar', planText: Object.fromEntries(ALL.map(p => [p, teamSize(p)])), owner: 'yes', team: 'no', note: 'Set in Settings → Team.' },
  { area: 'Team', feature: 'Team member dashboard sign-ins, with email invites', plans: STAFF_PLANS, owner: 'yes', team: 'no', routes: ['GET /api/team/logins', 'PUT /api/team/logins', 'POST /api/team/logins/:id/invite', 'DELETE /api/team/logins/:id'], gate: { file: 'server/staffAccess.js', pattern: /STAFF_PLANS/ } },
  { area: 'Team', feature: 'Reset a forgotten password by email', owner: 'yes', team: 'yes' },
  { area: 'Team', feature: 'Change password in Settings', owner: 'yes', team: 'no', routes: ['POST /api/auth/change-password'], note: 'Team members use "Forgot password" instead.' },
  { area: 'Team', feature: 'Sign in with Google', owner: 'yes', team: 'no' },

  // ── Account & billing ──────────────────────────────────────────
  { area: 'Account & billing', feature: 'Free trial, phone number and AI set up automatically at signup', owner: 'auto', team: 'na' },
  { area: 'Account & billing', feature: 'See the plan, upgrade, downgrade or cancel', owner: 'yes', team: 'no', routes: ['GET /api/billing', 'POST /api/billing/change-plan', 'POST /api/billing/cancel'] },
  { area: 'Account & billing', feature: 'Priority support from real people', plans: ['pro'], owner: 'yes', team: 'na', note: 'A promise on the pricing page; nothing in the code enforces it.', gate: { file: 'dashboard/plans.js', pattern: /Priority support/ } },
];

// What changed, newest first. Add a line here with every feature or customer-facing fix.
const CHANGES = [
  { date: '2026-12-04', kind: 'change', text: 'Website: new colourful look on Home, Features, Pricing, About, Contact and Resources (blue page tops, barber-pole stripes, colour sections, stickers, real dashboard screenshots on colour blocks); Home shows a day with Bimbly screen by screen, Resources guides are colour cards', commit: 'site b00a598..d54ed73' },
  { date: '2026-12-04', kind: 'change', text: 'Website Features page: walk-ins show the customer\'s side (QR sign, check-in form, texts, place in line); playable returning-caller call; Fade Room logo in the customer screenshots', commit: 'site f829e0f..d9d95a7' },
  { date: '2026-12-04', kind: 'change', text: 'Website brought up to date with the app: online payments (Payments replaces Deposits), returning callers, walk-in "you\'re in line" text and live place-in-line page, team email invites; fresh screenshots', commit: 'site 61fc225' },
  { date: '2026-12-04', kind: 'fix', text: 'Dashboard: opening a booking\'s Actions menu blanked the page for about 25 minutes after the dashboard build change; fixed and covered by a test', commit: '9b52b4d' },
  { date: '2026-12-04', kind: 'fix', text: 'Appointment reminder texts can no longer go out twice for the same booking (e.g. during an update of the system), and a failed reminder is retried the next hour', commit: '' },
  { date: '2026-12-04', kind: 'change', text: 'Walk-in check-in form: shop logo, services picked from the menu (one or more, required), team member from a list of who does them (optional)', commit: '' },
  { date: '2026-12-04', kind: 'new', text: 'Walk-ins: "you\'re in line" text with a link to a live "your place in line" page', commit: '' },
  { date: '2026-12-04', kind: 'new', text: 'AI receptionist offers returning callers "the same as last time?" and, asked what\'s on file, says only their last visit\'s service and team member', commit: '' },
  { date: '2026-12-04', kind: 'new', text: 'AI receptionist recognises returning callers by caller ID ("Am I speaking with Sarah?"), no longer asks "is this your first visit?", and keeps spelled names letter for letter', commit: '' },
  { date: '2026-12-04', kind: 'fix', text: 'AI receptionist: no longer reads out prices nobody asked for (e.g. all three stylist levels); no date said before checking the schedule, phone number asked once, callers who won\'t give a name still booked, goodbye said once', commit: '' },
  { date: '2026-12-04', kind: 'fix', text: '"New customer: Yes/No" on bookings now comes from the shop\'s records (a past visit by that phone and name), not the AI\'s guess; also set for online and hand-added bookings', commit: '' },
  { date: '2026-12-03', kind: 'fix', text: 'AI receptionist: "the number I\'m calling from" is enough to book (caller ID), right weekday for "next Friday"-style dates, prices only when asked', commit: '' },
  { date: '2026-12-01', kind: 'change', text: '"Powered by Bimbly" stays on every plan\'s booking page; no longer listed as a Solo plan feature (pricing pages too)', commit: '' },
  { date: '2026-12-01', kind: 'new', text: 'Admin console: this Features page', commit: 'db4d625' },
  { date: '2026-12-01', kind: 'new', text: 'AI hangs up after saying goodbye, and on silent lines', commit: '0175b46' },
  { date: '2026-12-01', kind: 'fix', text: 'Booking page: phone-friendly calendar; selected time no longer turns purple on mobile', commit: '49047fa' },
  { date: '2026-11-30', kind: 'new', text: 'Online payments, prepay to book and no-show deposits through Stripe, live for all shops', commit: '2d05447' },
  { date: '2026-11-30', kind: 'new', text: 'Refund, charge no-show deposit and waive in the booking Actions menu (owner only)', commit: '9890015' },
  { date: '2026-11-30', kind: 'new', text: 'Booking page: Terms, Privacy and Cookies pages for customers', commit: '6347dd0' },
  { date: '2026-11-30', kind: 'new', text: 'Team members get email invites, set their own password and can reset it', commit: 'e55f7f9' },
  { date: '2026-11-29', kind: 'fix', text: 'AI sometimes booked with empty details (output cap raised)', commit: '4475803' },
  { date: '2026-11-29', kind: 'fix', text: 'Setup wizard updates the AI receptionist again', commit: 'b4a6d73' },
  { date: '2026-11-29', kind: 'new', text: 'Add booking: client lookup, live availability and "Book anyway"', commit: 'd06a04e' },
  { date: '2026-11-28', kind: 'new', text: 'Edit bookings: time, length, services, team member, notes (owner and team)', commit: 'b006959' },
  { date: '2026-11-28', kind: 'new', text: 'Team member sign-ins (Starter and Pro)', commit: '719122c' },
  { date: '2026-11-28', kind: 'new', text: 'Assign or reassign a team member from the Actions menu', commit: 'f5d83e4' },
];

const AREAS = [...new Set(FEATURES.map(f => f.area))];
const plansOf = f => f.plans || ALL;

module.exports = { FEATURES, CHANGES, AREAS, PLAN_ORDER, PLAN_INFO, plansOf };
