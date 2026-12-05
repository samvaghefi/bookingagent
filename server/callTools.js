'use strict';
const log = require('./log');

/**
 * callTools — what the AI receptionist hears back when it uses its tools.
 *
 *   checkAvailability  → which times are open (called before offering any time)
 *   lookupService      → is a service offered, and its price and length
 *   bookAppointment    → re-checked here right before saving, so two callers
 *                        can't grab the same time
 *
 * Replies are plain sentences written for a voice model: they start with
 * today's date (so relative dates stay right) and say exactly which times to offer.
 */

const { DateTime } = require('luxon');
const availability = require('./availabilityService');
const { spokenDuration, spokenPrice } = require('./vapiHelpers');

const { parseDate, parseTime, spokenTime, spokenDate, describeRanges, DEFAULT_TZ } = availability;

function todayLine(tz) {
  const now = DateTime.now().setZone(tz).setLocale('en-US');
  return `Today is ${now.toFormat('cccc, LLLL d, yyyy')} and it is ${now.toFormat('h:mm a')}.`;
}

// The next two weeks with their weekdays, so the model looks dates up instead of working them
// out ("next Friday" was once booked on a Wednesday). The prompt tells it to use this list.
const DATE_LIST_DAYS = 14;
function upcomingDatesLine(tz) {
  const today = DateTime.now().setZone(tz).setLocale('en-US').startOf('day');
  const days = Array.from({ length: DATE_LIST_DAYS }, (_, i) => today.plus({ days: i + 1 }))
    .map(d => `${d.toFormat('cccc, LLLL d')} is ${d.toISODate()}`);
  return `Coming dates: ${days.join('; ')}.`;
}

// "A", "A or B", "A, B or C"
function orList(items) {
  if (items.length <= 1) return items[0] || '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

// "Aiden Clarke (Stylist)" using the team list
function withRoles(names, members) {
  return names.map(n => {
    const m = members.find(x => x.name === n);
    return m && m.role ? `${n} (${m.role})` : n;
  });
}

function altText(alts, tz, originalDate) {
  if (!alts.length) return 'There are no open times in the next week.';
  const sameDay = alts.every(a => a.date === originalDate);
  const times = alts.map(a => spokenTime(a.minutes));
  const list = times.length > 1 ? `${times.slice(0, -1).join(', ')} or ${times[times.length - 1]}` : times[0];
  return sameDay
    ? `The closest open times that day are ${list}.`
    : `The next open times are on ${spokenDate(alts[0].date, tz)}: ${list}.`;
}

const REASONS = {
  closed: 'the shop is closed that day',
  outside_hours: "that's outside opening hours",
  past: 'that time has already passed',
  blocked: "the shop isn't taking bookings then",
  member_busy: 'they are already booked then',
  member_not_eligible: "they don't do this service",
  busy: "we're fully booked then",
};

/**
 * checkAvailability tool. args: { date, time?, service?, preferredBarber? }
 * Returns the sentence the AI should use.
 */
async function handleCheckAvailability(business, args = {}, { onAvailable } = {}) {
  const tz = business.timezone || DEFAULT_TZ;
  const head = `${todayLine(tz)} ${upcomingDatesLine(tz)}`;
  const date = parseDate(args.date, tz);
  if (!date) {
    return `${head} I need the date as YYYY-MM-DD (for example ${DateTime.now().setZone(tz).plus({ days: 1 }).toISODate()}). Work out the date the caller means, then check again.`;
  }

  const members = availability.normalizeMembers(business);
  const member = availability.findMember(members, args.preferredBarber);
  const unknownMember = args.preferredBarber && !member && !['anyone', 'any', 'no preference', 'none'].includes(String(args.preferredBarber).trim().toLowerCase());
  const teamMember = member ? member.name : undefined;
  // Only ever name people who do this service (never the whole team by default)
  const label = m => (m.role ? `${m.name} (${m.role})` : m.name);
  const teamNote = team => (!team || !team.length || members.length < 2 ? ''
    : team.length === 1 ? ` Only ${label(team[0])} does this service.`
    : ` Team members who do this service: ${team.map(label).join(', ')}. Only offer these names.`);
  const memberNote = team => (unknownMember
    ? ` There is no team member called "${args.preferredBarber}".${teamNote(team) || ' These times are for anyone.'}`
    : '');

  const when = spokenDate(date, tz);

  if (args.time) {
    const at = parseTime(args.time);
    if (at == null) return `${head} I couldn't read the time "${args.time}". Use 24-hour HH:MM, like 14:30.`;
    const r = await availability.checkSlot(business, { date, time: args.time, service: args.service, teamMember });
    const free = withRoles(r.freeMembers || [], members);
    if (r.available) {
      const onlyOne = r.freeMembers && r.freeMembers.length === 1 ? r.freeMembers[0] : null;
      if (onAvailable) await onAvailable({ date, time: args.time, service: args.service, preferredBarber: teamMember || onlyOne });
      const who = teamMember ? ` with ${teamMember}`
        : onlyOne ? ` with ${free[0]}`
        : free.length ? `. Free for this service then: ${orList(free)}. If the caller wants someone, offer only these names` : '';
      return `${head} Yes, ${spokenTime(at)} on ${when} is available${who} (${spokenDuration(r.duration)}).${memberNote(r.team)} You can book it.`;
    }

    // They asked for someone: say who else could take that time, then that person's next times
    const others = withRoles(r.othersFree || [], members);
    const othersText = others.length ? ` Free at ${spokenTime(at)} for this service instead: ${orList(others)}.` : '';
    if (r.reason === 'member_not_eligible') {
      return `${head} ${teamMember} doesn't do ${args.service}.${teamNote(r.team)}${othersText} If the caller wants ${teamMember}, call lookupService to find the service at their level, then check again.`;
    }
    const why = REASONS[r.reason] || 'it is not available';
    if (teamMember && r.reason === 'member_busy') {
      return `${head} ${spokenTime(at)} on ${when} is NOT available with ${teamMember}: ${why}.${othersText} ${others.length ? `Or, with ${teamMember}: ` : ''}${altText(r.alternatives, tz, date)} Only offer these times and names.`;
    }
    return `${head} ${spokenTime(at)} on ${when} is NOT available${teamMember ? ` with ${teamMember}` : ''}: ${why}. ${altText(r.alternatives, tz, date)}${memberNote(r.team)} Only offer these times.`;
  }

  const day = await availability.getDayAvailability(business, date, { service: args.service, teamMember });
  // A team member who doesn't do the service has no times at all: say why, not "no open times
  // in the next week" (Framar call 2026-12-04, a Senior Stylist cut asked for with a Creative Director)
  const doesIt = (day.team || []).some(m => String(m.name).toLowerCase() === String(teamMember || '').toLowerCase());
  if (teamMember && args.service && (day.team || []).length && !doesIt) {
    return `${head} ${teamMember} doesn't do ${args.service}.${teamNote(day.team)} If the caller wants ${teamMember}, call lookupService to find the service at their level, then check again.`;
  }
  if (day.closed) {
    const r = await availability.checkSlot(business, { date, time: '00:00', service: args.service, teamMember });
    return `${head} The shop is closed on ${when}. ${altText(r.alternatives, tz, date)}${memberNote(r.team)} Only offer these times.`;
  }
  const ranges = describeRanges(day.slots);
  if (!ranges) {
    const r = await availability.checkSlot(business, { date, time: '23:59', service: args.service, teamMember });
    return `${head} There are no open times on ${when}${teamMember ? ` with ${teamMember}` : ''}. ${altText(r.alternatives, tz, date)}${memberNote(r.team)} Only offer these times.`;
  }
  return `${head} Open start times on ${when}${teamMember ? ` with ${teamMember}` : ''} for an appointment that takes ${spokenDuration(day.duration)}: ${ranges} (every thirty minutes).${unknownMember ? memberNote(day.team) : (teamMember ? '' : teamNote(day.team))} Only offer times from this list. As soon as the caller picks a time, call checkAvailability again with that exact time (HH:MM) before you go on: it confirms the time is still free and shows who is free.`;
}

/**
 * Re-check a requested booking right before saving.
 * Returns { ok: true, durationMinutes, teamMember } or { ok: false, message }.
 * Fails open: if the check itself errors, the booking goes ahead.
 */
async function checkBeforeBooking(business, { date, time, service, preferredBarber }) {
  const tz = business.timezone || DEFAULT_TZ;
  try {
    const isoDate = parseDate(date, tz);
    const at = parseTime(time);
    if (!isoDate || at == null) return { ok: true };

    const members = availability.normalizeMembers(business);
    const member = availability.findMember(members, preferredBarber);
    const r = await availability.checkSlot(business, { date: isoDate, time, service, teamMember: member ? member.name : undefined });
    if (r.available) {
      return { ok: true, durationMinutes: r.duration, teamMember: member ? member.name : null };
    }
    const why = REASONS[r.reason] || 'it is not available';
    return {
      ok: false,
      message: `NOT BOOKED. ${spokenTime(at)} on ${spokenDate(isoDate, tz)} is not available: ${why}. ${altText(r.alternatives, tz, isoDate)} Tell the caller, ask which of these times works, then call bookAppointment again with the new time.`,
    };
  } catch (err) {
    log.error('⚠️  Availability re-check failed, booking anyway:', err.message);
    return { ok: true };
  }
}

// What bookAppointment must have before anything is saved. The model sometimes
// calls the tool with no arguments; saving those created empty bookings.
const REQUIRED_BOOKING_FIELDS = [
  ['name', "the caller's name (customerName)"],
  ['customerPhone', 'their phone number (customerPhone)'],
  ['service', 'the service (service)'],
  ['date', 'the date (appointmentDate, YYYY-MM-DD)'],
  ['time', 'the time (appointmentTime, HH:MM)'],
];

// Returns null when complete, else the reply telling the model what's missing.
// When we know some of the details (from the call so far), the reply includes the
// exact arguments to send, so the model copies them instead of repeating an empty call.
function incompleteBookingMessage(bookingData, known = null) {
  const missing = REQUIRED_BOOKING_FIELDS
    .filter(([key]) => !bookingData[key] || !String(bookingData[key]).trim())
    .map(([, label]) => label);
  if (!missing.length) return null;
  let reply = `NOT BOOKED. The booking was not saved because these were missing: ${missing.join(', ')}. `;
  if (known && Object.keys(known).length) {
    const template = {
      customerName: bookingData.name || known.name || "<the caller's name>",
      customerPhone: bookingData.customerPhone || known.customerPhone || '<their phone number>',
      callbackNumber: bookingData.customerPhone || known.customerPhone || '<their phone number>',
      service: bookingData.service || known.service || '<the exact service name>',
      appointmentDate: bookingData.date || known.date || '<YYYY-MM-DD>',
      appointmentTime: bookingData.time || known.time || '<HH:MM>',
      preferredBarber: bookingData.preferredBarber || known.preferredBarber || '',
      specialRequests: bookingData.specialRequests || 'none',
    };
    reply += `Call bookAppointment again now with these arguments, replacing anything in <angle brackets> with what the caller told you: ${JSON.stringify(template)}. `;
  } else {
    reply += 'If you already have them from the conversation, call bookAppointment again right away with ALL fields filled in. Otherwise ask the caller. ';
  }
  return reply + "Don't tell the caller they're booked until bookAppointment replies \"Booking confirmed\". Don't mention a technical problem to the caller.";
}

/**
 * Fill missing booking fields from the call so far (mutates bookingData):
 * the name and note from saveCallerDetails, the caller's own number, and the date/time/service/team member that
 * checkAvailability last said were free. Explicit arguments always win.
 * Returns what is known, for the retry reply.
 */
function fillFromCall(bookingData, slot, callerNumber, caller = {}) {
  const known = {};
  if (caller.name) {
    known.name = caller.name;
    if (!bookingData.name) bookingData.name = caller.name;
  }
  if (caller.specialRequests && (!bookingData.specialRequests || /^none$/i.test(String(bookingData.specialRequests).trim()))) {
    bookingData.specialRequests = caller.specialRequests;
  }
  if (caller.phone && !callerNumber) callerNumber = caller.phone;
  if (callerNumber) {
    known.customerPhone = callerNumber;
    if (!bookingData.customerPhone) bookingData.customerPhone = callerNumber;
  }
  if (slot) {
    Object.assign(known, { date: slot.date, time: slot.time, service: slot.service, preferredBarber: slot.preferredBarber });
    const sameSlot = (!bookingData.date || bookingData.date === slot.date) && (!bookingData.time || String(bookingData.time).slice(0, 5) === String(slot.time).slice(0, 5));
    if (sameSlot) {
      if (!bookingData.date) bookingData.date = slot.date;
      if (!bookingData.time) bookingData.time = slot.time;
      if (!bookingData.preferredBarber && slot.preferredBarber) bookingData.preferredBarber = slot.preferredBarber;
    }
    if (!bookingData.service && slot.service) bookingData.service = slot.service;
  }
  return Object.keys(known).length ? known : null;
}

// ── lookupService ─────────────────────────────────────────────────────────────
// The caller names a service; reply with whether the shop offers it and, if so,
// its price and length in words. The prompt only lists names, so this is where
// the assistant gets prices and lengths.

const SYNONYMS = [
  [/\bcolor\b/g, 'colour'],
  [/\bhighlight\b|\blowlight\b|\bhilight\b/g, 'highlights'],
  [/\bhaircut\b/g, 'cut'],
  [/\btrim\b/g, 'cut'],
  [/\bblow ?dry\b|\bblowout\b/g, 'finish'],
  [/\bwash\b|\bshampoo\b/g, 'cleanse'],
  [/\bladies\b|\bwoman\b|\bfemale\b/g, 'women'],
  [/\bgents?\b|\bman\b|\bmale\b/g, 'men'],
];
const STOP = new Set(['a', 'an', 'the', 'and', 'for', 'my', 'me', 'i', 'to', 'get', 'do', 'you', 'your', 'some', 'of', 'with', 'service', 'appointment', 'please', 'hair', 'want', 'like', 'would', 'need']);

// Reply to a successful (or repeated) bookAppointment. Spells out what was saved, because the
// model often sends the call with empty arguments (the server fills them from the call) and,
// told only "confirmed", it thinks nothing was booked and keeps calling the tool again.
function bookedMessage(booking, tz = DEFAULT_TZ, { repeat = false, smsSent = true } = {}) {
  const minutes = parseTime(booking.time);
  const when = [booking.date ? spokenDate(booking.date, tz) : '', minutes != null ? `at ${spokenTime(minutes)}` : '']
    .filter(Boolean).join(' ');
  const parts = [
    booking.service || 'the appointment',
    booking.preferredBarber ? `with ${booking.preferredBarber}` : '',
    when ? `on ${when}` : '',
    booking.name ? `for ${booking.name}` : '',
  ].filter(Boolean).join(' ');
  return [
    repeat ? 'ALREADY BOOKED (this exact appointment was saved earlier in this call; nothing new was saved).'
           : 'BOOKED. The appointment is saved:',
    `${parts}.`,
    smsSent ? 'A confirmation text was sent to the caller.' : '',
    'The booking is complete. Do NOT call bookAppointment again for this appointment.',
    'Now tell the caller they are booked (day, time, team member), ask if there is anything else, and if not, thank them, say goodbye and call endCall.',
  ].filter(Boolean).join(' ');
}

function serviceWords(text) {
  let t = String(text || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ');
  t = t.split(' ').map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)).join(' ');
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t.split(' ').map(w => (w === 'highlights' ? 'highlight' : w)).filter(w => w && !STOP.has(w));
}

function describeService(s) {
  const bits = [];
  const price = spokenPrice(s.price);
  if (price) bits.push(price === 'free' ? 'is free' : `is ${price}`);
  const length = spokenDuration(s.duration_minutes);
  if (length) bits.push(`takes about ${length}`);
  const what = bits.length ? bits.join(' and ') : 'is on the menu (no price or length is set; the shop will confirm)';
  return `${s.name} ${what}.${s.description ? ` ${s.description}.` : ''}`;
}

// Pure: services = [{ name, price, duration_minutes, description }]
function lookupServiceReply(services, query) {
  const list = services || [];
  if (!list.length) return "This shop hasn't added its services yet. Take the caller's request and let them know the shop will confirm the price and time.";
  const q = String(query || '').trim();
  if (!q) return 'Ask the caller which service they would like, then call lookupService with it.';

  const qWords = serviceWords(q);
  const exact = list.find(s => serviceWords(s.name).join(' ') === qWords.join(' '));
  if (exact) return `${describeService(exact)} Use the service name "${exact.name}" when you check availability or book.`;

  const scored = list.map(s => {
    const sWords = serviceWords(s.name);
    // A whole-word match counts 1, a prefix match ("perm" → "permanent") counts less
    const points = qWords.reduce((sum, w) => sum + (sWords.includes(w) ? 1
      : sWords.some(x => w.length > 3 && x.length > 3 && (x.startsWith(w) || w.startsWith(x))) ? 0.75 : 0), 0);
    return { s, score: qWords.length ? points / qWords.length : 0, hits: points };
  }).filter(x => x.hits > 0);

  const best = scored.length ? Math.max(...scored.map(x => x.score)) : 0;
  if (best < 0.5) {
    return `We don't offer "${q}". Don't read out the whole menu. Tell the caller we don't have that, ask what they're looking for, and suggest something similar only if it's clearly related. Services the shop offers include: ${list.slice(0, 12).map(s => s.name).join(', ')}${list.length > 12 ? ', and more' : ''}.`;
  }
  const matches = scored.filter(x => x.score === best).sort((a, b) => b.hits - a.hits).slice(0, 5).map(x => x.s);
  if (matches.length === 1) {
    return `${describeService(matches[0])} Only say the price if the caller asked about price; then say it exactly as written here, never rounded. Use the service name "${matches[0].name}" when you check availability or book.`;
  }
  return `There are ${matches.length} options for "${q}": ${matches.map(describeService).join(' ')} Tell the caller the option names and ask which one they'd like. Don't say the prices unless the caller asked about price; if they ask, say them exactly as written here, never rounded. Use that exact service name when you check availability or book.`;
}

async function handleLookupService(business, args = {}) {
  const services = await availability.loadServices(business);
  return lookupServiceReply(services, args.service || args.name || args.query);
}

// ── identifyCaller: is this a returning client? (voice AI preview, server/aiPreview.js) ──
// Built from clientService.callerOnFile(). Decided with the user 2026-12-04: recognise from
// caller ID only; confirm, never reveal (first name only, nothing else on file); a shared
// phone → ask who the appointment is for, never list names; hidden number → new caller.
// Step 3, "same as last time" (decided with the user 2026-12-04): offered once, only after the
// caller confirms who they are; only the service and team member of their most recent visit
// are ever said (never its date, price or notes); "what's on file?" gets that and nothing more.
function sameAsLastTimeLines(visit) {
  if (!visit || !visit.service) return [];
  const what = visit.teamMember ? `${visit.service} with ${visit.teamMember}` : visit.service;
  const plain = visit.teamMember ? `the service "${visit.service}" with ${visit.teamMember}` : `the service "${visit.service}"`;
  return [
    `Their last visit was ${plain}.`,
    `Only once they've confirmed they are this client, and only if they haven't already said what they'd like: offer it once, in plain words, for example "Would you like the same as last time, ${spokenServiceHint(what)}?" Don't offer it again.`,
    `If they want it: use service "${visit.service}"${visit.teamMember ? ` and preferredBarber "${visit.teamMember}"` : ''} for checkAvailability and bookAppointment, and ask what day and time they'd like.`,
    `If they ask what's on file or what they had last time before confirming who they are, don't refuse: ask "Am I speaking with <first name>?" first. Once they've confirmed, tell them only "Last time you had ${spokenServiceHint(what)}." Never say the date of that visit, what they paid, any notes, or any other visit.`,
  ];
}
// "Men's Cut & Finish – Senior Stylist with Jason Lee" → a hint the model can say naturally
function spokenServiceHint(text) {
  return 'a ' + String(text).replace(/\s*&\s*/g, ' and ').replace(/\s+–\s+/g, ', ');
}

// The model often answers straight after this lookup, before any checkAvailability, and then
// worked dates out in its head ("tomorrow is Thursday, January 14th": evals after-hours-late,
// 4/5 on 2026-12-04). So this reply starts with the same date list checkAvailability gives,
// and ends by sending it on to checkAvailability for any time.
const IDENTIFY_NEXT = "Now carry on with what the caller asked, following your usual rules: if they mentioned a day or time, call checkAvailability before you say whether a time is free.";
function identifyCallerReply(onFile, tz = DEFAULT_TZ) {
  return `${todayLine(tz)} ${upcomingDatesLine(tz)} ${identifyCallerCore(onFile)} ${IDENTIFY_NEXT}`;
}
function identifyCallerCore(onFile) {
  const asNew = 'Ask for their name as usual. Never say or hint at anything the shop has on file.';
  if (!onFile || onFile.kind === 'hidden') return `No caller ID on this call, so treat them as a new caller. ${asNew}`;
  if (onFile.kind === 'unknown') return `The client list couldn't be checked just now, so treat them as a new caller. ${asNew}`;
  if (onFile.kind === 'several') {
    return `Several clients share this phone number. Don't say any names. Ask who the appointment is for and get their full name as usual, then call saveCallerDetails. ${asNew}`;
  }
  if (onFile.kind === 'one') {
    const full = String(onFile.name || '').trim().replace(/\s+/g, ' ');
    const first = full.split(' ')[0];
    return [
      `A returning client has this phone number. Their first name is ${first}; the full name on file is "${full}".`,
      `Ask "Am I speaking with ${first}?" using the first name only. Never say their last name or anything else about them or their visits, even if they ask what's on file${onFile.lastVisit ? ', except their last visit as described below, once they have confirmed who they are' : ''}.`,
      `If they say yes: call saveCallerDetails with customerName "${full}" and don't ask for their name again (if they spell or correct it, use their version). Don't ask who the appointment is for; only if the caller says it's for someone else, ask that person's full name.`,
      `If they say no, or someone else is calling: say "No problem", ask for their full name as usual, and don't mention ${first} again.`,
      ...sameAsLastTimeLines(onFile.lastVisit),
    ].join(' ');
  }
  return `This number has no past visits on file, so treat them as a new caller. ${asNew}`;
}

module.exports = { identifyCallerReply, upcomingDatesLine, bookedMessage, handleCheckAvailability, checkBeforeBooking, incompleteBookingMessage, handleLookupService, lookupServiceReply, fillFromCall };
