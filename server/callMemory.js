'use strict';

/**
 * callMemory — what the server has already confirmed during one phone call.
 *
 * The voice model sometimes calls bookAppointment with no arguments, then keeps
 * repeating the empty call. Every tool call for a call comes through this server,
 * so we remember the last time checkAvailability said was free (date, time,
 * service, team member) and the caller's name from saveCallerDetails. bookAppointment fills missing fields from it, and when
 * something is still missing the reply spells out the exact arguments to send.
 *
 * In memory only (one Render instance); entries expire after 2 hours.
 */

const TTL_MS = 2 * 60 * 60 * 1000;
const calls = new Map();

function entry(callId) {
  if (!callId) return null;
  const now = Date.now();
  for (const [id, e] of calls) if (now - e.at > TTL_MS) calls.delete(id);
  if (!calls.has(callId)) calls.set(callId, { at: now, confirmed: null, caller: {}, failedBookings: 0 });
  const e = calls.get(callId);
  e.at = now;
  return e;
}

// checkAvailability said this exact time is free
function rememberAvailable(callId, { date, time, service, preferredBarber }) {
  const e = entry(callId);
  if (e && date && time) e.confirmed = { date, time, service: service || null, preferredBarber: preferredBarber || null };
}

function confirmedSlot(callId) {
  const e = entry(callId);
  return e ? e.confirmed : null;
}

// saveCallerDetails: the caller's name (and phone / note) as soon as they're heard
function rememberCaller(callId, { customerName, customerPhone, specialRequests } = {}) {
  const e = entry(callId);
  if (!e) return;
  const clean = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
  if (clean(customerName)) e.caller.name = clean(customerName);
  if (clean(customerPhone)) e.caller.phone = clean(customerPhone);
  if (clean(specialRequests) && !/^none$/i.test(specialRequests.trim())) e.caller.specialRequests = clean(specialRequests);
}

function callerDetails(callId) {
  const e = entry(callId);
  return e ? { ...e.caller } : {};
}

function countFailedBooking(callId) {
  const e = entry(callId);
  if (!e) return 1;
  e.failedBookings += 1;
  return e.failedBookings;
}

function forget(callId) {
  calls.delete(callId);
}

module.exports = { rememberAvailable, confirmedSlot, rememberCaller, callerDetails, countFailedBooking, forget, _calls: calls };
