/**
 * What Bimbly is and what it actually does today, for the competitor monitor
 * (daily intel email, index.js) and the research report (researchReport.js).
 *
 * BUILT FROM THE CODE each time it runs, so it can't go stale:
 *   - plans, prices, team-member limits and "every plan includes" come from
 *     dashboard/plans.js, the same file the dashboard's Billing page uses
 *   - each feature is listed only if its code is in the repo (SHIPPED: file +
 *     pattern). Rename or delete that code and the feature drops out; the unit
 *     test tests/unit/bimblyContext.test.js fails so the marker gets updated
 *   - NOT_YET_BUILT items drop out by themselves once code for them appears
 *
 * The only hand-written parts are the positioning lines (who it's for, where)
 * and the NOT_YET_BUILT list. Remove an item from that list when it ships.
 */

const fs = require('fs');
const path = require('path');
const { PLAN_ORDER, PLAN_INFO, EVERY_PLAN } = require('../dashboard/plans');

const ROOT = path.join(__dirname, '..');
const read = rel => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; } };
const has = (rel, pattern) => { const src = read(rel); return !!src && (!pattern || pattern.test(src)); };

// Shipped features: each is claimed only while its code exists.
const SHIPPED = [
  { feature: 'Voice AI answers every call 24/7 and books straight into the schedule', file: 'server/callTools.js', pattern: /bookAppointment/ },
  { feature: 'AI checks live availability (hours, each team member\'s bookings, blocked time, Google Calendar busy) before offering or booking a time, and never double-books', file: 'server/availabilityService.js', pattern: /function checkSlot/ },
  { feature: 'Multi-staff shops: each team member has their own schedule; callers can ask for a specific barber/stylist/technician or "anyone"', file: 'server/availabilityService.js', pattern: /function eligibleMembers/ },
  { feature: 'Per-service skills: set who does each service (by role or person); the AI and booking page only offer qualified people', file: 'server/availabilityService.js', pattern: /staff_roles|eligibleMembers/ },
  { feature: 'Several services in one visit, with lengths added up', file: 'server/serviceMenu.js', pattern: /splitServiceNames/ },
  { feature: 'AI ends the call itself after saying goodbye, and hangs up on silent lines (no idle minutes)', file: 'server/vapiService.js', pattern: /type: 'endCall'/ },
  { feature: 'AI looks up service prices and lengths from the shop\'s menu', file: 'server/callTools.js', pattern: /lookupServiceReply/ },
  { feature: 'Online booking page (link for Google Maps and Instagram) using the same availability engine', file: 'server/bookingPageRoutes.js' },
  { feature: 'Walk-in line with a QR code check-in and "you\'re up next" texts', file: 'server/queueService.js', pattern: /notifyCustomer/ },
  { feature: 'No-show deposits: the customer saves a card when booking online (or by text link after a phone booking); the shop charges or waives it from the dashboard. Paid into the shop\'s own Stripe account', file: 'server/paymentsService.js', pattern: /function chargeNoShow/ },
  { feature: 'Online payments on the booking page: pay now, or required prepayment to book (unpaid holds released after 30 min); sales tax by province; refunds from the dashboard. Each shop gets its own Stripe account (Stripe Connect), money goes straight to the shop, Bimbly takes no cut', file: 'server/paymentsService.js', pattern: /function createBookingCheckout/ },
  { feature: 'Text confirmations and automatic reminders (Twilio)', file: 'server/reminderService.js', pattern: /sendDueReminders/ },
  { feature: 'Reschedule and cancellation texts to the customer', file: 'server/notificationService.js', pattern: /sendRescheduleSMS[\s\S]*sendCancellationSMS|sendCancellationSMS[\s\S]*sendRescheduleSMS/ },
  { feature: 'Google Calendar sync: bookings appear in the shop\'s calendar, and busy times there block the AI', file: 'server/calendarService.js', pattern: /createCalendarEvent/ },
  { feature: 'Blocked time (one-off or weekly, whole shop or one team member)', file: 'server/calendarRoutes.js', pattern: /calendar_blocks/ },
  { feature: 'AI receptionist recognises returning callers by caller ID and greets them by first name ("Am I speaking with Sarah?"), without sharing anything on file', file: 'server/callTools.js', pattern: /function identifyCallerReply/ },
  { feature: 'AI receptionist offers returning callers "the same as last time?" (the service and team member from their last visit)', file: 'server/callTools.js', pattern: /function sameAsLastTimeLines/ },
  { feature: 'Client list (CRM) built automatically from calls, online and walk-in bookings, with visit history', file: 'server/clientService.js', pattern: /ensureClient/ },
  { feature: 'Dashboard: add, edit (time, length, services), reassign, cancel bookings; client lookup and live clash warnings with "book anyway"', file: 'server/dashboardRoutes.js', pattern: /\/api\/bookings\/check/ },
  { feature: 'Team member dashboard sign-ins with limited access (Starter and Pro)', file: 'server/staffAccess.js', pattern: /STAFF_PLANS/ },
  { feature: 'Online booking page includes customer-facing Booking Terms, Privacy Notice and Cookie notice (no tracking cookies)', file: 'server/bookingPageRoutes.js', pattern: /LEGAL_PAGES/ },
  { feature: 'Email invites for team members: the owner enters their email, they set their own password from the invite; team members can reset a forgotten password themselves', file: 'server/staffInvite.js', pattern: /function buildInviteEmail/ },
  { feature: 'Bookings and numbers at a glance: busiest days, popular services, revenue estimate', file: 'server/dashboardRoutes.js', pattern: /\/api\/analytics/ },
  { feature: 'Download bookings and client list (Starter and Pro)', file: 'server/exportRoutes.js', pattern: /\/api\/export\/bookings/ },
  { feature: 'Optional call recording', file: 'server/dashboardRoutes.js', pattern: /call_recording_enabled/ },
  { feature: 'Self-serve signup with a free trial; a phone number and AI assistant are set up automatically', file: 'server/twilioProvisioningService.js' },
  { feature: 'Flat monthly price per shop: no per-booking fees, no call limits, no commission', file: 'dashboard/plans.js', pattern: /no call limit/ },
];

// Not built yet. Each drops out by itself once code matching `appears` exists.
// Remove an item here when it ships (and only list things that are truly missing).
const NOT_YET_BUILT = [
  { feature: 'Automatic Google review request texts after a visit', appears: /reviewRequest|review_request|sendReviewSMS/ },
  { feature: 'Reserve with Google integration', appears: /reserve.?with.?google/i },
  { feature: 'Live "your place in line" page for people waiting in the queue, linked from a "you\'re in line" text when they join (the line itself and the "you\'re up" text already exist)', appears: /queueStatusPage|queue_status_token|sendQueueJoinedSMS/ },
  { feature: 'Private client notes from the owner and team members that the voice AI reads silently when booking (extra time, their usual team member, a buffer for late arrivals) and never says to the caller', appears: /aiClientNotes|ai_notes|clientNotesForAI/ },
  { feature: 'Multi-shop / franchise plan: a head office account that sees every location\'s performance and schedule in one place', appears: /headOffice|head_office|organization_id/ },
  { feature: 'Square as a second payment processor: shops connect their own Square account (instead of Stripe) for online payments, no-show deposits and refunds', appears: /squareOAuth|square_merchant_id|connectSquare/ },
  { feature: 'Log of which team member changed which booking', appears: /booking_changes|audit_log|change_log/ },
  { feature: 'Self-serve choice of AI languages (English only by default; Korean can be switched on for a shop by hand)', appears: /LanguagePicker|supported_languages.*select/ },
];

const SCAN_FILES = ['server', 'dashboard'].flatMap(dir => {
  try { return fs.readdirSync(path.join(ROOT, dir)).filter(f => /\.(js|jsx)$/.test(f)).map(f => `${dir}/${f}`); } catch { return []; }
});
const appearsInCode = re => SCAN_FILES.some(f => re.test(read(f)));

function businessTypes() {
  const m = read('server/signupValidation.js').match(/BUSINESS_TYPES\s*=\s*\[([^\]]*)\]/);
  if (!m) return [];
  return m[1].split(',').map(s => s.trim().replace(/['"]/g, '')).filter(t => t && t !== 'other').map(t => `${t.replace('-', ' ')}s`);
}

const teamText = limit => (limit === Infinity ? 'unlimited team members' : limit === 1 ? '1 team member' : `up to ${limit} team members`);

function build() {
  const shipped = SHIPPED.filter(s => has(s.file, s.pattern)).map(s => s.feature);
  const missing = NOT_YET_BUILT.filter(n => !appearsInCode(n.appears)).map(n => n.feature);
  const pricing = PLAN_ORDER.map(id => {
    const p = PLAN_INFO[id];
    return { plan: p.name, price: p.price, currency: 'CAD', perMonth: true, perBookingFee: false, teamMembers: teamText(p.teamLimit), whoFor: p.who, includes: p.features };
  });
  const types = businessTypes();
  return {
    name: 'Bimbly AI',
    tagline: 'Every call answered. Every booking captured.',
    generatedFrom: 'the live codebase (dashboard/plans.js and feature code), not a hand-kept list',
    pricing,
    multiStaff: `Yes. ${pricing.map(p => `${p.plan}: ${p.teamMembers}`).join('; ')}. Each team member has their own schedule and calendar.`,
    everyPlanIncludes: EVERY_PLAN,
    keyFeatures: shipped,
    missingFeatures: missing,
    businessTypes: types,
    targetCustomer: `Independent ${types.length ? types.join(', ') : 'barbershops, hair salons and nail salons'} running on regulars, not chains`,
    geographicFocus: 'Canada (all provinces); first customers in Toronto',
    languages: 'English. Korean can be switched on for a shop by hand',
    positioning: 'Competes directly with Booksy and similar booking apps, adding an AI receptionist that answers the phone',
  };
}

module.exports = build();
module.exports.build = build;
module.exports.SHIPPED = SHIPPED;
module.exports.NOT_YET_BUILT = NOT_YET_BUILT;
