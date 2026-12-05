'use strict';
const log = require('./log');

/**
 * callMemory — what the server has already confirmed during one phone call.
 *
 * The voice model sometimes calls bookAppointment with no arguments, then keeps
 * repeating the empty call. Every tool call for a call comes through this server,
 * so we remember the last time checkAvailability said was free (date, time,
 * service, team member) and the caller's name from saveCallerDetails. bookAppointment
 * fills missing fields from it, and when something is still missing the reply spells
 * out the exact arguments to send.
 *
 * Stored in the call_memory table, so a redeploy mid-call or a second Render instance
 * doesn't lose it. The database is the source of truth; an in-process copy is used
 * only when the database can't be reached, so a database hiccup never breaks a call.
 * Entries expire after 2 hours.
 */

const TTL_MS = 2 * 60 * 60 * 1000;
const DB_TIMEOUT_MS = 2000;
const PRUNE_EVERY_MS = 10 * 60 * 1000;

const calls = new Map(); // fallback copy: callId → { at, confirmed, caller, failedBookings }
let db;                  // supabase client; null = in-process only
let lastPrune = 0;

function client() {
  if (db !== undefined) return db;
  // Tests use the in-process copy unless they inject a client with _setDb
  if (process.env.NODE_ENV === 'test' || !process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) return (db = null);
  const { createClient } = require('@supabase/supabase-js');
  return (db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY));
}

function withTimeout(promise) {
  let t;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error('call_memory timed out')), DB_TIMEOUT_MS); }),
  ]);
}

const blank = () => ({ at: Date.now(), confirmed: null, caller: {}, failedBookings: 0 });

function sweep() {
  const now = Date.now();
  for (const [id, e] of calls) if (now - e.at > TTL_MS) calls.delete(id);
}

function local(callId) {
  sweep();
  if (!calls.has(callId)) calls.set(callId, blank());
  return calls.get(callId);
}

// Current entry for a call: from the database when it's reachable, else the local copy.
async function load(callId) {
  const c = client();
  if (c) {
    try {
      const { data, error } = await withTimeout(
        c.from('call_memory').select('confirmed, caller, failed_bookings, updated_at').eq('call_id', callId).maybeSingle()
      );
      if (error) throw error;
      const fresh = data && Date.now() - new Date(data.updated_at).getTime() <= TTL_MS;
      const e = fresh
        ? { at: Date.now(), confirmed: data.confirmed || null, caller: data.caller || {}, failedBookings: data.failed_bookings || 0 }
        : blank();
      sweep();
      calls.set(callId, e);
      return e;
    } catch (err) {
      log.error('call_memory read failed, using in-process copy:', err.message);
    }
  }
  return local(callId);
}

async function save(callId, e) {
  e.at = Date.now();
  calls.set(callId, e);
  const c = client();
  if (!c) return;
  try {
    const { error } = await withTimeout(c.from('call_memory').upsert({
      call_id: callId,
      confirmed: e.confirmed,
      caller: e.caller,
      failed_bookings: e.failedBookings,
      updated_at: new Date(e.at).toISOString(),
    }));
    if (error) throw error;
  } catch (err) {
    log.error('call_memory write failed, kept in-process only:', err.message);
  }
  prune(c);
}

// Old calls are deleted now and then (never blocks the call)
function prune(c) {
  if (Date.now() - lastPrune < PRUNE_EVERY_MS) return;
  lastPrune = Date.now();
  const cutoff = new Date(Date.now() - TTL_MS).toISOString();
  Promise.resolve(c.from('call_memory').delete().lt('updated_at', cutoff))
    .then(r => { if (r && r.error) throw r.error; })
    .catch(err => log.error('call_memory prune failed:', err.message));
}

// checkAvailability said this exact time is free
async function rememberAvailable(callId, { date, time, service, preferredBarber } = {}) {
  if (!callId || !date || !time) return;
  const e = await load(callId);
  e.confirmed = { date, time, service: service || null, preferredBarber: preferredBarber || null };
  await save(callId, e);
}

async function confirmedSlot(callId) {
  if (!callId) return null;
  return (await load(callId)).confirmed;
}

// saveCallerDetails: the caller's name (and phone / note) as soon as they're heard
async function rememberCaller(callId, { customerName, customerPhone, specialRequests } = {}) {
  if (!callId) return;
  const e = await load(callId);
  const clean = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const caller = { ...e.caller };
  if (clean(customerName)) caller.name = clean(customerName);
  if (clean(customerPhone)) caller.phone = clean(customerPhone);
  if (clean(specialRequests) && !/^none$/i.test(specialRequests.trim())) caller.specialRequests = clean(specialRequests);
  e.caller = caller;
  await save(callId, e);
}

async function callerDetails(callId) {
  if (!callId) return {};
  return { ...(await load(callId)).caller };
}

async function countFailedBooking(callId) {
  if (!callId) return 1;
  const e = await load(callId);
  e.failedBookings += 1;
  await save(callId, e);
  return e.failedBookings;
}

async function forget(callId) {
  calls.delete(callId);
  const c = client();
  if (!c || !callId) return;
  try {
    const { error } = await withTimeout(c.from('call_memory').delete().eq('call_id', callId));
    if (error) throw error;
  } catch (err) {
    log.error('call_memory delete failed:', err.message);
  }
}

// Tests: inject a supabase-like client (or null for in-process only)
function _setDb(c) { db = c; lastPrune = 0; }

module.exports = { rememberAvailable, confirmedSlot, rememberCaller, callerDetails, countFailedBooking, forget, _calls: calls, _setDb, TTL_MS };
