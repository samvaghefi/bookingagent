const log = require('./log');
// Clients (the shop's CRM): one row per customer per shop, matched by phone and name
// (several people can share a phone).
//
// Phone numbers arrive in different shapes depending on where the booking came
// from ("+16475551234" from calls, "16475551234" from the booking page,
// "647 555 1234" typed by hand), so matching is done on the digits, never on
// the raw string. New clients are stored as +1XXXXXXXXXX when possible.

const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// Comparable key: digits only, North American numbers without the leading 1
function phoneKey(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') return d.slice(1);
  return d;
}

// Storage format: +1XXXXXXXXXX for North American numbers, else as given (trimmed)
function toE164(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return String(phone || '').trim();
}

// Every spelling the same number may have been saved under
function phoneVariants(phone) {
  const raw = String(phone || '').trim();
  const key = phoneKey(phone);
  const set = new Set([raw, key]);
  if (key.length === 10) ['1' + key, '+1' + key].forEach(v => set.add(v));
  return [...set].filter(Boolean);
}

// ── Names: one phone can belong to several people (a parent booking for kids,
// a couple sharing a number), so clients are matched on phone AND name. ───────
function nameTokens(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/['-]/g, '').split(/\s+/).filter(Boolean);
}

// Same person? "Sam" = "Sam Smith" (shorter name contained in the longer one),
// "Sam Daniel" = "Sam Daniels", "Alice J" = "Alice James", but "Sam Smith" ≠ "Sam Daniels"
function sameName(a, b) {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // equal, an initial ("J" = "James"), or one word starting the other ("Daniel" = "Daniels")
  const word = (x, y) => x === y || ((Math.min(x.length, y.length) >= 3 || Math.min(x.length, y.length) === 1) && (x.startsWith(y) || y.startsWith(x)));
  return short.every((t, i) => long.some((u, j) => word(t, u) && (i > 0 || j === 0)));
}

/**
 * Which client each booking belongs to. Bookings are matched by phone; when
 * several clients share that phone, by name (else the earliest client).
 * Returns Map(clientId → bookings[]).
 */
function bookingsByClient(clients, bookings) {
  const byPhone = new Map();
  for (const c of clients || []) {
    const key = phoneKey(c.phone);
    if (!key) continue;
    if (!byPhone.has(key)) byPhone.set(key, []);
    byPhone.get(key).push(c);
  }
  for (const list of byPhone.values()) list.sort((x, y) => String(x.created_at || '').localeCompare(String(y.created_at || '')));
  const out = new Map((clients || []).map(c => [c.id, []]));
  for (const b of bookings || []) {
    const list = byPhone.get(phoneKey(b.customer_phone));
    if (!list) continue;
    const owner = list.length === 1 ? list[0] : (list.find(c => sameName(c.name, b.customer_name)) || list[0]);
    out.get(owner.id).push(b);
  }
  return out;
}

// Bookings that never happened don't count as visits
const NOT_A_VISIT = new Set(['cancelled', 'no-show']);

// Visits, last visit, favourite service and team member, per client id.
// today (YYYY-MM-DD, shop time zone): when given, upcoming bookings aren't visits yet.
function statsByClient(clients, bookings, today = null) {
  const result = {};
  for (const [id, all] of bookingsByClient(clients, bookings)) {
    const list = all.filter(b => !NOT_A_VISIT.has(b.status) && (!today || !b.appointment_date || b.appointment_date <= today));
    const services = {}, barbers = {};
    let last = null;
    for (const b of list) {
      if (b.appointment_date && (!last || b.appointment_date > last)) last = b.appointment_date;
      const svc = Array.isArray(b.service_ids) ? b.service_ids[0] : null;
      if (svc) services[svc] = (services[svc] || 0) + 1;
      if (b.preferred_barber) barbers[b.preferred_barber] = (barbers[b.preferred_barber] || 0) + 1;
    }
    const top = o => Object.keys(o).sort((x, y) => o[y] - o[x])[0] || null;
    result[id] = { visit_count: list.length, last_visit: last, preferred_service: top(services), preferred_barber: top(barbers) };
  }
  return result;
}

// Make sure this customer is in the shop's client list: an existing client with
// the same phone and the same name is reused, otherwise a new one is added.
// Never overwrites a client the shop already has (they may have edited the name
// or notes). Never throws: a booking must not fail because of the CRM.
async function ensureClient(businessId, { name, phone }) {
  const cleanName = String(name || '').trim();
  if (!businessId || !cleanName || phoneKey(phone).length < 7) return null;
  try {
    const { data: existing, error: findErr } = await supabase
      .from('clients')
      .select('id, name')
      .eq('business_id', businessId)
      .in('phone', phoneVariants(phone));
    if (findErr) throw findErr;
    const match = (existing || []).find(c => sameName(c.name, cleanName));
    if (match) return match;

    const { data: created, error } = await supabase
      .from('clients')
      .insert({ business_id: businessId, name: cleanName.slice(0, 100), phone: toE164(phone) })
      .select('id')
      .single();
    if (error && error.code !== '23505') throw error; // 23505 = added at the same moment
    return created || null;
  } catch (err) {
    log.warn('⚠️  Could not add client (non-blocking):', err.message);
    return null;
  }
}

// ── New or returning? Decided by the server from the shop's own records, never
// guessed by the AI. Returning = this person (same phone AND same name: phones are
// shared) has at least one past visit at this shop that wasn't cancelled or a no-show.
// Someone who only booked and cancelled, or has only upcoming bookings, is still new.
// No phone (hidden caller ID) or no real name → new: we never guess who it is.
const PLACEHOLDER_NAME = /^phone caller\b/i; // "Phone caller (name not given)"

// Pure: does this person have a past visit among these clients/bookings (all for one phone)?
function hasPastVisit({ name, clients, bookings, today }) {
  const cleanName = String(name || '').trim();
  if (!cleanName || PLACEHOLDER_NAME.test(cleanName)) return false;
  const isVisit = b => !NOT_A_VISIT.has(b.status) && !!b.appointment_date && (!today || b.appointment_date <= today);
  // A client is on file for this phone: use the same attribution as the client profile
  // (bookings → client by name when the phone is shared), so the flag and the profile agree.
  const owner = (clients || []).find(c => sameName(c.name, cleanName));
  if (owner) {
    const mine = bookingsByClient(clients, bookings).get(owner.id) || [];
    if (mine.some(isVisit)) return true;
  }
  // No client row (older bookings, or the owner renamed the client): match the bookings by name
  return (bookings || []).some(b => isVisit(b) && sameName(b.customer_name, cleanName));
}

// Today (YYYY-MM-DD) in the shop's time zone
function shopToday(business) {
  const { DateTime } = require('luxon');
  const now = DateTime.now().setZone((business && business.timezone) || 'America/Toronto');
  return (now.isValid ? now : DateTime.now().setZone('America/Toronto')).toISODate();
}

/**
 * true = returning, false = new, null = couldn't tell (DB error: the caller keeps
 * whatever it had). Never throws. Call it BEFORE saving the new booking.
 */
async function isReturningCustomer(business, { name, phone }) {
  const businessId = business && business.id;
  if (!businessId || phoneKey(phone).length < 7) return false;
  const today = shopToday(business);
  try {
    const variants = phoneVariants(phone);
    const [cl, bk] = await Promise.all([
      supabase.from('clients').select('id, name, phone, created_at').eq('business_id', businessId).in('phone', variants),
      supabase.from('bookings').select('id, customer_name, customer_phone, appointment_date, status').eq('business_id', businessId).in('customer_phone', variants),
    ]);
    if (cl.error) throw cl.error;
    if (bk.error) throw bk.error;
    return hasPastVisit({ name, clients: cl.data || [], bookings: bk.data || [], today });
  } catch (err) {
    log.warn('⚠️  Could not check new/returning customer (non-blocking):', err.message);
    return null;
  }
}

// ── Who is calling? (voice AI caller recognition, from caller ID only) ─────────
// Pure. clients/bookings = everything on file for the caller's phone. Returns
//   { kind: 'new' }                      nobody with a past visit on this number
//   { kind: 'one', name }                exactly one person with a past visit (name on file)
//   { kind: 'several', count }           a shared phone: two or more such people
// Names come from client rows first, then booking names that match no client.
// Last visit (step 3, "same as last time"): with lastVisit = { services, team } (the shop's
// menu rows now, with staff_roles/staff_members, and its team members { name, role }),
// { kind: 'one' } also gets lastVisit: { service, teamMember } from that person's most recent
// visit that happened. A service no longer on the menu → no lastVisit; a team member who has
// left, or who doesn't do that service now → teamMember null (Framar call 2026-12-04 offered a
// Senior Stylist cut with a Creative Director, which can't be booked). Without the option: none.
function lastVisitOf({ name, clients, bookings, today, menu }) {
  const isVisit = b => !NOT_A_VISIT.has(b.status) && !!b.appointment_date && (!today || b.appointment_date <= today);
  const owner = (clients || []).find(c => sameName(c.name, name));
  const mine = new Set(owner ? (bookingsByClient(clients, bookings).get(owner.id) || []) : []);
  (bookings || []).forEach(b => { if (sameName(b.customer_name, name)) mine.add(b); });
  const last = [...mine].filter(isVisit)
    .sort((a, b) => `${b.appointment_date} ${b.appointment_time || ''}`.localeCompare(`${a.appointment_date} ${a.appointment_time || ''}`))[0];
  if (!last) return null;
  const services = (Array.isArray(last.service_ids) ? last.service_ids : []).filter(Boolean);
  const rows = (menu.services || []).map(m => (typeof m === 'string' ? { name: m } : m));
  const team = (menu.team || []).map(m => (typeof m === 'string' ? { name: m } : m));
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const onMenu = n => rows.find(m => same(m.name, n));
  if (!services.length || !services.every(onMenu)) return null;
  const service = services.map(n => onMenu(n).name).join(' + ');
  let member = last.preferred_barber ? team.find(m => same(m.name, last.preferred_barber)) || null : null;
  if (member) {
    const { eligibleMembers } = require('./availabilityService');
    const eligible = eligibleMembers(rows, service, team); // null = anyone does it
    if (eligible && !eligible.some(n => same(n, member.name))) member = null;
  }
  return { service, teamMember: member ? member.name : null };
}

function callerOnFileFrom({ clients, bookings, today, lastVisit = null }) {
  const people = [];
  const add = name => {
    const clean = String(name || '').trim();
    if (!clean || PLACEHOLDER_NAME.test(clean)) return;
    if (people.some(p => sameName(p, clean))) return;
    people.push(clean);
  };
  (clients || []).forEach(c => add(c.name));
  (bookings || []).forEach(b => add(b.customer_name));
  const returning = people.filter(name => hasPastVisit({ name, clients, bookings, today }));
  if (!returning.length) return { kind: 'new' };
  if (returning.length === 1) {
    const out = { kind: 'one', name: returning[0] };
    if (lastVisit) {
      const visit = lastVisitOf({ name: returning[0], clients, bookings, today, menu: lastVisit });
      if (visit) out.lastVisit = visit;
    }
    return out;
  }
  return { kind: 'several', count: returning.length };
}

// The same, read from the database. { kind: 'hidden' } when there's no usable caller ID;
// { kind: 'unknown' } when the lookup failed. Never throws.
// withLastVisit: also find their last visit (checked against the current menu and team)
async function callerOnFile(business, phone, { withLastVisit = false } = {}) {
  const businessId = business && business.id;
  if (!businessId || phoneKey(phone).length < 7) return { kind: 'hidden' };
  try {
    const variants = phoneVariants(phone);
    const [cl, bk] = await Promise.all([
      supabase.from('clients').select('id, name, phone, created_at').eq('business_id', businessId).in('phone', variants),
      supabase.from('bookings').select('id, customer_name, customer_phone, appointment_date, appointment_time, status, service_ids, preferred_barber').eq('business_id', businessId).in('customer_phone', variants),
    ]);
    if (cl.error) throw cl.error;
    if (bk.error) throw bk.error;
    let lastVisit = null;
    if (withLastVisit) {
      const availability = require('./availabilityService');
      const { data: rows, error } = await supabase.from('services').select('name, staff_roles, staff_members, is_active').eq('business_id', businessId);
      if (error) throw error;
      lastVisit = { services: (rows || []).filter(r => r.name && r.is_active !== false), team: availability.normalizeMembers(business) };
    }
    return callerOnFileFrom({ clients: cl.data || [], bookings: bk.data || [], today: shopToday(business), lastVisit });
  } catch (err) {
    log.warn('⚠️  Caller lookup failed (non-blocking):', err.message);
    return { kind: 'unknown' };
  }
}

module.exports = { phoneKey, toE164, phoneVariants, ensureClient, sameName, bookingsByClient, statsByClient, hasPastVisit, isReturningCustomer, callerOnFileFrom, callerOnFile, shopToday };
