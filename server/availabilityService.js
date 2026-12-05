'use strict';
const log = require('./log');

/**
 * availabilityService — one source of truth for "is this time free?"
 *
 * Used by phone calls (Vapi checkAvailability / bookAppointment), the public
 * booking page, and the dashboard calendar. A time is free when it is:
 *   - inside the opening hours from Settings → Hours
 *   - not in the past
 *   - not covered by blocked time (Settings → Calendar)
 *   - not busy in Google Calendar (when connected)
 *   - and a team member is free once existing bookings are counted
 *
 * The decision logic (computeDay) is pure and unit-tested. The loaders around
 * it fetch data and fail open on Google errors, so a calendar outage never
 * stops a shop from taking bookings.
 */

const { createClient } = require('@supabase/supabase-js');
const { splitServiceNames } = require('./serviceMenu');
const { DateTime } = require('luxon');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DEFAULT_TZ = 'America/Toronto';
const DEFAULT_DURATION = 30;
const SLOT_STEP = 30;
// What Settings → Hours shows (and saves) for a day with nothing stored yet.
// Must match DEFAULT_HOURS in dashboard/src/08-settings.jsx so the owner, the AI and the
// booking page all agree.
const DEFAULT_DAY_HOURS = { open: '09:00', close: '18:00', closed: false };

// ── Small helpers ─────────────────────────────────────────────────────────────

function norm(name) {
  return String(name || '').trim().toLowerCase();
}

// "14:30", "14:30:00", "2:30 PM", "2pm", "9 am" → minutes since midnight (or null)
function parseTime(input) {
  if (input == null) return null;
  const s = String(input).trim().toLowerCase().replace(/\./g, '');
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3];
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith('p') && h < 12) h += 12;
    if (ap.startsWith('a') && h === 12) h = 0;
  } else if (h > 23) return null;
  return h * 60 + min;
}

function toHHMM(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// 870 → "2:30 PM"
function spokenTime(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const ap = h >= 12 && h < 24 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
}

function spokenDate(date, tz) {
  return DateTime.fromISO(date, { zone: tz }).setLocale('en-CA').toFormat('cccc, LLLL d');
}

// "2026-11-14", "today", "tomorrow" → ISO date in the shop's time zone (or null)
function parseDate(input, tz) {
  const now = DateTime.now().setZone(tz);
  const s = String(input || '').trim().toLowerCase();
  if (s === 'today') return now.toISODate();
  if (s === 'tomorrow') return now.plus({ days: 1 }).toISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && DateTime.fromISO(s).isValid) return s;
  return null;
}

function normalizeMembers(business) {
  const raw = business.team_members || business.barbers || [];
  return raw
    .map(m => (typeof m === 'string' ? { name: m, calendarId: '' } : { calendarId: '', ...m }))
    .filter(m => m && m.name);
}

function findMember(members, name) {
  if (!name) return null;
  const n = norm(name);
  if (!n || ['anyone', 'any', 'no preference', 'none', 'whoever'].includes(n)) return null;
  return members.find(m => norm(m.name) === n)
    || members.find(m => norm(m.name).split(/\s+/)[0] === n.split(/\s+/)[0])
    || null;
}

// Service length from the shop's menu (exact name first, then partial match)
// A service on the menu by name (exact first, then partial match)
function findService(services, name) {
  const n = norm(name);
  const list = services || [];
  return list.find(s => norm(s.name) === n)
    || list.find(s => n && (norm(s.name).includes(n) || n.includes(norm(s.name))))
    || null;
}

// Several services ("A + B", or an array) add up.
function serviceDuration(services, serviceName) {
  const names = splitServiceNames(serviceName, (services || []).map(s => s.name));
  if (!names.length) return DEFAULT_DURATION;
  return names.reduce((total, name) => {
    const hit = findService(services, name);
    const d = hit && parseInt(hit.duration_minutes, 10);
    return total + (d > 0 ? d : DEFAULT_DURATION);
  }, 0);
}

/**
 * Who on the team does these services (Settings → Services → "Who does this").
 * A member qualifies if their role is in staff_roles or their name is in
 * staff_members. Several services: they must do all of them.
 * Returns normalised member names, or null when anyone can do it. A setting that
 * matches nobody on the team is ignored, so a typo never blocks all bookings.
 */
function eligibleMembers(services, serviceName, members) {
  const names = splitServiceNames(serviceName, (services || []).map(s => s.name));
  if (!names.length || !(members || []).length) return null;
  let allowed = null;
  for (const name of names) {
    const svc = findService(services, name);
    if (!svc) continue;
    const roles = (svc.staff_roles || []).map(norm).filter(Boolean);
    const people = (svc.staff_members || []).map(norm).filter(Boolean);
    if (!roles.length && !people.length) continue;
    const ok = members.filter(m => roles.includes(norm(m.role)) || people.includes(norm(m.name))).map(m => norm(m.name));
    if (!ok.length) continue;
    allowed = allowed ? allowed.filter(n => ok.includes(n)) : ok;
  }
  return allowed;
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && aEnd > bStart;
}

// ── Blocked time: expand stored rules onto one date ──────────────────────────
// Returns [{ start, end, member }] in minutes for that date (member null = whole shop)
function blocksForDate(blockRows, date, tz) {
  const weekday = DateTime.fromISO(date, { zone: tz }).weekday; // 1=Mon..7=Sun
  const out = [];
  for (const b of blockRows || []) {
    if (b.start_date && date < b.start_date) continue;
    if (b.end_date && date > b.end_date) continue;
    if (b.repeat === 'weekly' && !(b.weekdays || []).map(Number).includes(weekday)) continue;
    const allDay = !b.start_time || !b.end_time;
    out.push({
      id: b.id,
      start: allDay ? 0 : parseTime(b.start_time),
      end: allDay ? 24 * 60 : parseTime(b.end_time),
      member: b.team_member || null,
      note: b.note || '',
      allDay,
    });
  }
  return out;
}

// ── The decision (pure) ───────────────────────────────────────────────────────
/**
 * @param {object} p
 * @param {object} p.dayHours      { open:'09:00', close:'18:00', closed:false } or undefined
 * @param {Array}  p.members       [{ name }]  (empty = single-person shop)
 * @param {Array}  p.bookings      [{ start, end, member }] minutes; member null = anyone
 * @param {Array}  p.blocks        [{ start, end, member }] minutes; member null = whole shop
 * @param {Array}  p.busy          [{ start, end, member }] Google busy; member null = whole shop
 * @param {number|null} p.nowMinutes  minutes now if the date is today, -1 if in the past, null if future
 * @param {number} p.duration      minutes needed
 * @param {string} [p.teamMember]  requested member name
 * @param {string[]|null} [p.eligible] normalised names of members who do the service (null = anyone)
 * @param {number} [p.step]        slot spacing in minutes
 * @param {number} [p.at]          check only this start time (minutes)
 */
function computeDay(p) {
  const dayHours = p.dayHours;
  if (!dayHours || dayHours.closed || !dayHours.open || !dayHours.close) {
    return { closed: true, slots: [] };
  }
  const open = parseTime(dayHours.open);
  const close = parseTime(dayHours.close);
  if (open == null || close == null || close <= open) return { closed: true, slots: [] };

  const duration = Math.max(5, p.duration || DEFAULT_DURATION);
  const members = (p.members && p.members.length) ? p.members : [{ name: null }];
  const memberKey = m => norm(m.name);
  const known = new Set(members.map(memberKey));
  const requested = p.teamMember ? findMember(members, p.teamMember) : null;

  const shopWide = [...(p.blocks || []), ...(p.busy || [])].filter(x => !x.member);
  const perMember = [...(p.blocks || []), ...(p.busy || [])].filter(x => x.member);

  const evaluate = start => {
    const end = start + duration;
    if (start < open || end > close) return { available: false, reason: 'outside_hours' };
    if (p.nowMinutes === -1 || (p.nowMinutes != null && start <= p.nowMinutes)) return { available: false, reason: 'past' };
    if (shopWide.some(x => overlaps(start, end, x.start, x.end))) return { available: false, reason: 'blocked' };

    const free = members.filter(m => {
      const key = memberKey(m);
      if (perMember.some(x => norm(x.member) === key && overlaps(start, end, x.start, x.end))) return false;
      if ((p.bookings || []).some(b => b.member && norm(b.member) === key && overlaps(start, end, b.start, b.end))) return false;
      return true;
    });
    // Bookings with no team member (or one no longer on the team) each need someone
    const unassigned = (p.bookings || []).filter(b =>
      (!b.member || !known.has(norm(b.member))) && overlaps(start, end, b.start, b.end)).length;

    const canDo = m => !p.eligible || !m.name || p.eligible.includes(memberKey(m));
    if (requested) {
      if (!canDo(requested)) return { available: false, reason: 'member_not_eligible' };
      const isFree = free.some(m => memberKey(m) === memberKey(requested));
      if (!isFree) return { available: false, reason: 'member_busy' };
      if (free.length - 1 < unassigned) return { available: false, reason: 'busy' };
      return { available: true, freeMembers: [requested.name] };
    }
    const freeForService = free.filter(canDo);
    if (free.length <= unassigned || !freeForService.length) return { available: false, reason: 'busy' };
    return { available: true, freeMembers: freeForService.map(m => m.name).filter(Boolean) };
  };

  if (p.at != null) {
    return { closed: false, open, close, duration, check: { time: toHHMM(p.at), minutes: p.at, ...evaluate(p.at) } };
  }

  const step = p.step || SLOT_STEP;
  const slots = [];
  for (let t = open; t + duration <= close; t += step) {
    slots.push({ time: toHHMM(t), minutes: t, ...evaluate(t) });
  }
  return { closed: false, open, close, duration, slots };
}

// ── Google Calendar busy times ────────────────────────────────────────────────
// Busy times from the shop's connected Google account, for a date range.
// Events Bimbly created for its own bookings are skipped (the booking already
// counts). Returns [{ start: DateTime, end: DateTime, member }]. Fails open.
async function loadGoogleBusy(business, members, fromDate, toDate, tz) {
  if (!business.google_access_token || !business.google_refresh_token) return [];
  const { getCalendarClient } = require('./calendarService');
  const timeMin = DateTime.fromISO(fromDate, { zone: tz }).startOf('day');
  const timeMax = DateTime.fromISO(toDate, { zone: tz }).endOf('day');

  const memberCals = members.filter(m => m.calendarId && m.calendarId !== 'primary');
  // The connected (primary) calendar belongs to the owner. If nobody on the
  // team has their own calendar, treat it as the whole shop's calendar.
  const primaryMember = memberCals.length ? (members[0] ? members[0].name : null) : null;

  const out = [];
  try {
    const calendar = await getCalendarClient(business);

    const { data: bookingRows } = await supabase
      .from('bookings')
      .select('google_calendar_event_id')
      .eq('business_id', business.id)
      .gte('appointment_date', fromDate)
      .lte('appointment_date', toDate)
      .not('google_calendar_event_id', 'is', null);
    const ownEvents = new Set((bookingRows || []).map(r => r.google_calendar_event_id));

    let pageToken;
    do {
      const res = await calendar.events.list({
        calendarId: 'primary',
        timeMin: timeMin.toISO(),
        timeMax: timeMax.toISO(),
        singleEvents: true,
        maxResults: 250,
        pageToken,
        fields: 'nextPageToken,items(id,status,transparency,start,end,extendedProperties)',
      });
      for (const ev of res.data.items || []) {
        if (ev.status === 'cancelled' || ev.transparency === 'transparent') continue;
        if (ownEvents.has(ev.id) || ev.extendedProperties?.private?.bimblyBookingId) continue;
        const start = ev.start?.dateTime
          ? DateTime.fromISO(ev.start.dateTime).setZone(tz)
          : DateTime.fromISO(ev.start?.date, { zone: tz }).startOf('day');
        const end = ev.end?.dateTime
          ? DateTime.fromISO(ev.end.dateTime).setZone(tz)
          : DateTime.fromISO(ev.end?.date, { zone: tz }).startOf('day');
        if (start.isValid && end.isValid) out.push({ start, end, member: primaryMember });
      }
      pageToken = res.data.nextPageToken;
    } while (pageToken);

    if (memberCals.length) {
      const fb = await calendar.freebusy.query({
        requestBody: { timeMin: timeMin.toISO(), timeMax: timeMax.toISO(), items: memberCals.map(m => ({ id: m.calendarId })) },
      });
      for (const m of memberCals) {
        for (const b of fb.data.calendars?.[m.calendarId]?.busy || []) {
          out.push({ start: DateTime.fromISO(b.start).setZone(tz), end: DateTime.fromISO(b.end).setZone(tz), member: m.name });
        }
      }
    }
  } catch (err) {
    log.warn(`⚠️  Google Calendar check failed for ${business.id} (continuing without it):`, err.message);
  }
  return out;
}

// Clip DateTime intervals to one date → minutes on that date
function intervalsForDate(intervals, date, tz) {
  const dayStart = DateTime.fromISO(date, { zone: tz }).startOf('day');
  const dayEnd = dayStart.plus({ days: 1 });
  const out = [];
  for (const iv of intervals) {
    if (iv.end <= dayStart || iv.start >= dayEnd) continue;
    const s = iv.start < dayStart ? 0 : Math.round(iv.start.diff(dayStart, 'minutes').minutes);
    const e = iv.end > dayEnd ? 24 * 60 : Math.round(iv.end.diff(dayStart, 'minutes').minutes);
    if (e > s) out.push({ start: s, end: e, member: iv.member || null });
  }
  return out;
}

// ── Loader: the shop's service menu (for the lookupService call tool) ───────
async function loadServices(business) {
  const { data, error } = await supabase
    .from('services')
    .select('name, price, duration_minutes, description, is_active')
    .eq('business_id', business.id);
  if (error) throw error;
  return (data || []).filter(s => s.name && s.is_active !== false);
}

// The shop's service names, so a name with " + " in it isn't split into two.
// Never throws: on any error it returns [], and names split on every " + " as before.
async function loadServiceNames(businessId) {
  try {
    const { data, error } = await supabase.from('services').select('name').eq('business_id', businessId);
    if (error) throw error;
    return (data || []).map(s => s && s.name).filter(Boolean);
  } catch (err) {
    log.error('loadServiceNames failed, splitting on every " + ":', err.message);
    return [];
  }
}

// ── Loader: everything needed for a date range, fetched once ──────────────────
async function loadContext(business, fromDate, toDate, { includeGoogle = true } = {}) {
  const tz = business.timezone || DEFAULT_TZ;
  const members = normalizeMembers(business);

  const [{ data: services }, { data: bookings, error: bookingsErr }, blocksRes] = await Promise.all([
    supabase.from('services').select('*').eq('business_id', business.id),
    supabase.from('bookings')
      .select('id, customer_name, appointment_date, appointment_time, duration_minutes, preferred_barber, service_ids, status')
      .eq('business_id', business.id)
      .gte('appointment_date', fromDate)
      .lte('appointment_date', toDate),
    supabase.from('calendar_blocks')
      .select('*')
      .eq('business_id', business.id)
      .lte('start_date', toDate),
  ]);
  if (bookingsErr) throw bookingsErr;
  // Table may not exist yet (migration not applied) — carry on without blocks
  const blockRows = blocksRes.error ? [] : (blocksRes.data || []).filter(b => !b.end_date || b.end_date >= fromDate);

  const active = (bookings || []).filter(b => !['cancelled', 'canceled', 'no-show', 'no_show'].includes(norm(b.status)));
  const google = includeGoogle ? await loadGoogleBusy(business, members, fromDate, toDate, tz) : [];

  return { business, tz, members, services: services || [], bookings: active, blockRows, google };
}

function dayInputs(ctx, date) {
  const { tz, business } = ctx;
  const weekday = DateTime.fromISO(date, { zone: tz }).weekday;
  const now = DateTime.now().setZone(tz);
  const today = now.toISODate();
  const nowMinutes = date < today ? -1 : date === today ? now.hour * 60 + now.minute : null;

  const bookings = ctx.bookings
    .filter(b => b.appointment_date === date && b.appointment_time)
    .map(b => {
      const start = parseTime(String(b.appointment_time).slice(0, 5));
      const dur = parseInt(b.duration_minutes, 10) > 0 ? parseInt(b.duration_minutes, 10) : serviceDuration(ctx.services, b.service_ids);
      return { id: b.id, start, end: start + dur, member: b.preferred_barber || null, name: b.customer_name, service: Array.isArray(b.service_ids) ? b.service_ids.join(', ') : b.service_ids };
    })
    .filter(b => b.start != null);

  return {
    dayHours: (business.business_hours || {})[DAY_KEYS[weekday - 1]] || DEFAULT_DAY_HOURS,
    members: ctx.members,
    bookings,
    blocks: blocksForDate(ctx.blockRows, date, tz),
    busy: intervalsForDate(ctx.google, date, tz),
    nowMinutes,
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

// All slots for one date. opts: { durationMinutes, service, teamMember, step }
async function getDayAvailability(business, date, opts = {}) {
  const ctx = opts.ctx || await module.exports.loadContext(business, date, date);
  const duration = opts.durationMinutes || serviceDuration(ctx.services, opts.service);
  const eligible = eligibleMembers(ctx.services, opts.service, ctx.members);
  return {
    date, timezone: ctx.tz, team: teamFor(ctx.members, eligible),
    ...computeDay({ ...dayInputs(ctx, date), duration, teamMember: opts.teamMember, eligible, step: opts.step }),
  };
}

// Members who do the service, as [{ name, role }] (whole team when anyone can)
function teamFor(members, eligible) {
  return (members || [])
    .filter(m => m.name && (!eligible || eligible.includes(norm(m.name))))
    .map(m => ({ name: m.name, role: m.role || '' }));
}

// Check one start time. Returns { available, reason, duration, alternatives }
// withMembers: also list every team member with canDo / conflict at that time
// (the dashboard's "Add a booking" shows who is free while the shop fills it in).
async function checkSlot(business, { date, time, service, teamMember, durationMinutes, withMembers = false }) {
  const tz = business.timezone || DEFAULT_TZ;
  const at = parseTime(time);
  const ctx = await module.exports.loadContext(business, date, DateTime.fromISO(date, { zone: tz }).plus({ days: 7 }).toISODate());
  const duration = durationMinutes || serviceDuration(ctx.services, service);
  const eligible = eligibleMembers(ctx.services, service, ctx.members);
  const inputs = dayInputs(ctx, date);
  const day = computeDay({ ...inputs, duration, teamMember, eligible, at: at == null ? -9999 : at });
  const check = day.closed ? { available: false, reason: 'closed' } : day.check;
  // Asked for someone who is busy (or doesn't do this service): who else could take that time?
  let othersFree = [];
  if (!check.available && teamMember && !day.closed && at != null) {
    const anyone = computeDay({ ...inputs, duration, eligible, at }).check;
    if (anyone && anyone.available) othersFree = anyone.freeMembers.filter(n => norm(n) !== norm(teamMember));
  }
  const alternatives = check.available || check.reason === 'member_not_eligible' ? [] : findAlternatives(ctx, date, at, duration, teamMember, eligible);
  const out = { date, time: at == null ? null : toHHMM(at), duration, timezone: tz, team: teamFor(ctx.members, eligible), ...check, othersFree, alternatives };
  if (withMembers) {
    out.members = ctx.members.filter(m => m.name).map(m => ({
      name: m.name,
      role: m.role || '',
      canDo: !eligible || eligible.includes(norm(m.name)),
      conflict: at == null || day.closed ? null : memberConflict(inputs, m.name, at, at + duration),
    }));
    // The chosen member's clash in detail ("Priya Shah already has Omar Khan at 12:00 PM")
    const picked = teamMember && out.members.find(m => norm(m.name) === norm(teamMember));
    out.conflict = picked && !check.available && check.reason === 'member_busy' ? picked.conflict : null;
  }
  return out;
}

// Nearest free times on the same day, else the first free times in the next 7 days
function findAlternatives(ctx, date, at, duration, teamMember, eligible = null, count = 3) {
  const same = computeDay({ ...dayInputs(ctx, date), duration, teamMember, eligible });
  const free = (same.slots || []).filter(s => s.available);
  if (free.length) {
    const target = at == null ? 0 : at;
    return free
      .sort((a, b) => Math.abs(a.minutes - target) - Math.abs(b.minutes - target))
      .slice(0, count)
      .sort((a, b) => a.minutes - b.minutes)
      .map(s => ({ date, time: s.time, minutes: s.minutes }));
  }
  for (let i = 1; i <= 7; i++) {
    const d = DateTime.fromISO(date, { zone: ctx.tz }).plus({ days: i }).toISODate();
    const day = computeDay({ ...dayInputs(ctx, d), duration, teamMember, eligible });
    const open = (day.slots || []).filter(s => s.available);
    if (open.length) return open.slice(0, count).map(s => ({ date: d, time: s.time, minutes: s.minutes }));
  }
  return [];
}

// Group free start times into spoken ranges: "9 AM to 11:30 AM, and 2 PM to 5 PM"
function describeRanges(slots, step = SLOT_STEP) {
  const free = slots.filter(s => s.available).map(s => s.minutes);
  if (!free.length) return '';
  const ranges = [];
  let start = free[0];
  let prev = free[0];
  for (const m of free.slice(1)) {
    if (m - prev > step) { ranges.push([start, prev]); start = m; }
    prev = m;
  }
  ranges.push([start, prev]);
  const parts = ranges.map(([a, b]) => (a === b ? spokenTime(a) : `${spokenTime(a)} to ${spokenTime(b)}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}` : parts[0];
}

// ── Assigning a booking to a team member ──────────────────────────────────────
// What stops `memberName` from taking start..end on this day (pure). Shop-wide
// blocks and hours are ignored: the booking already holds that time.
// Returns null when free, or { type: 'booking', name, start } | { type: 'blocked', note } | { type: 'calendar' }.
function memberConflict(inputs, memberName, start, end) {
  const key = norm(memberName);
  const clash = list => (list || []).find(x => x.member && norm(x.member) === key && overlaps(start, end, x.start, x.end));
  const booking = clash(inputs.bookings);
  if (booking) return { type: 'booking', name: booking.name || '', start: toHHMM(booking.start) };
  const block = clash(inputs.blocks);
  if (block) return { type: 'blocked', note: block.note || '' };
  if (clash(inputs.busy)) return { type: 'calendar' };
  return null;
}

/**
 * Each team member for one booking: does the service, free at that time?
 * The booking itself is left out, so its current member shows as free.
 * Returns { members: [{ name, role, current, canDo, conflict }] }.
 */
async function assignOptions(business, booking) {
  const date = booking.appointment_date;
  const ctx = await module.exports.loadContext(business, date, date);
  ctx.bookings = ctx.bookings.filter(b => String(b.id) !== String(booking.id));
  const inputs = dayInputs(ctx, date);
  const start = parseTime(String(booking.appointment_time || '').slice(0, 5));
  const duration = parseInt(booking.duration_minutes, 10) > 0
    ? parseInt(booking.duration_minutes, 10) : serviceDuration(ctx.services, booking.service_ids);
  const eligible = eligibleMembers(ctx.services, booking.service_ids, ctx.members);
  const current = norm(booking.preferred_barber);
  return {
    members: ctx.members.map(m => ({
      name: m.name,
      role: m.role || '',
      current: !!current && norm(m.name) === current,
      canDo: !eligible || eligible.includes(norm(m.name)),
      conflict: start == null ? null : memberConflict(inputs, m.name, start, start + duration),
    })),
  };
}

// ── Editing a booking (new time, length, services or team member) ────────────
/**
 * Is the edited booking's new slot free? The booking itself is left out, so it
 * never clashes with its old self. The dashboard warns on a clash and the shop
 * can save anyway (overlaps made by the shop are allowed; the AI never makes one).
 * ignorePast: the time didn't change (e.g. a booking in progress made longer).
 * Returns { available, reason, conflict } where conflict is memberConflict()'s detail.
 */
async function checkEdit(business, bookingId, { date, time, duration, service, teamMember, ignorePast = false }) {
  const ctx = await module.exports.loadContext(business, date, date);
  ctx.bookings = ctx.bookings.filter(b => String(b.id) !== String(bookingId));
  const inputs = dayInputs(ctx, date);
  if (ignorePast) inputs.nowMinutes = null;
  const start = parseTime(time);
  if (start == null) return { available: false, reason: 'bad_time', conflict: null };
  const eligible = eligibleMembers(ctx.services, service, ctx.members);
  const day = computeDay({ ...inputs, duration, teamMember: teamMember || undefined, eligible, at: start });
  if (day.closed) return { available: false, reason: 'closed', conflict: null };
  const { available, reason } = day.check;
  const conflict = teamMember && reason === 'member_busy' ? memberConflict(inputs, teamMember, start, start + duration) : null;
  return { available, reason: available ? null : reason, conflict };
}

module.exports = {
  // pure
  computeDay, memberConflict, blocksForDate, intervalsForDate, parseTime, parseDate, toHHMM, spokenTime, spokenDate,
  loadServices, loadServiceNames, serviceDuration, eligibleMembers, findService, findMember, normalizeMembers, describeRanges, DAY_KEYS, DEFAULT_TZ, DEFAULT_DAY_HOURS,
  // data
  loadContext, dayInputs, getDayAvailability, checkSlot, findAlternatives, assignOptions, checkEdit,
};
