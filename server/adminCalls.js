'use strict';
const log = require('./log');

/**
 * Call quality in the admin console (Calls tab): every AI call with how it ended,
 * so problems show up before a shop notices.
 *
 *   GET /admin/api/calls?period=…   calls in the period (no transcripts), newest first
 *   GET /admin/api/calls/:id        one call: transcript, summary, booking
 *   GET /admin/calls/:id/recording  play (302 to a short-lived link) or ?download=1
 *
 * Recordings sit in Vapi's private storage: the URL saved in call_log can't be
 * opened. Vapi's GET /call/:id/mono-recording (API key) answers with a signed link
 * that expires, so we ask for a fresh one each time. Gone once Vapi drops the call.
 *
 * Transcripts come from call_log (filled by the end-of-call-report webhook and
 * callLog.syncFromVapi); Vapi itself deletes calls after 14 days.
 */

const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const { resolvePeriod, shopKind } = require('./adminStats');
const { syncFromVapi } = require('./callLog');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const MAX_CALLS = 2000;
const HUNG_UP_SECONDS = 20;

const OUTCOMES = {
  booked: 'Booked',
  no_booking: 'No booking',
  hung_up: 'Hung up early',
  silence: 'Went silent',
  error: 'Error',
};

// How a call ended. bookedIds: Set of call ids that produced a booking.
function classifyCall(call, bookedIds = new Set()) {
  if (bookedIds.has(call.call_id)) return 'booked';
  const reason = String(call.ended_reason || '').toLowerCase();
  if (/error|fail|fault|pipeline|no-server|unknown/.test(reason) && !/customer-ended|assistant-ended|hangup/.test(reason)) return 'error';
  if (reason.includes('silence')) return 'silence';
  if (Number(call.duration_seconds || 0) < HUNG_UP_SECONDS) return 'hung_up';
  return 'no_booking';
}

async function loadBusinesses() {
  const { data, error } = await supabase.from('businesses').select('id, name, email, is_active, subscription_status, admin_exclude');
  if (error) throw error;
  return Object.fromEntries((data || []).map(b => [b.id, b]));
}

async function bookingsForCalls(callIds) {
  const out = {};
  for (let i = 0; i < callIds.length; i += 200) {
    const { data, error } = await supabase.from('bookings')
      .select('id, vapi_call_id, customer_name, service_ids, appointment_date, appointment_time, status')
      .in('vapi_call_id', callIds.slice(i, i + 200));
    if (error) throw error;
    for (const b of data || []) out[b.vapi_call_id] = b;
  }
  return out;
}

const shopInfo = biz => (biz
  ? { id: biz.id, name: biz.name, kind: shopKind(biz) }
  : { id: null, name: 'Unknown shop', kind: 'test' });

async function loadCalls(periodKey) {
  const period = resolvePeriod(periodKey);
  const warnings = [];
  try { await syncFromVapi(); } catch (err) { warnings.push(`Couldn't fetch the newest calls from Vapi (${err.message}).`); }

  const { data, error } = await supabase.from('call_log')
    .select('call_id, business_id, customer_number, started_at, duration_seconds, ended_reason, vapi_cost_usd, summary, caller_opening')
    .gte('started_at', period.from).lte('started_at', period.to)
    .order('started_at', { ascending: false })
    .limit(MAX_CALLS);
  if (error) throw error;
  const rows = data || [];
  const [businesses, booked] = await Promise.all([loadBusinesses(), bookingsForCalls(rows.map(r => r.call_id))]);
  const bookedIds = new Set(Object.keys(booked));

  const calls = rows.map(r => ({
    id: r.call_id,
    startedAt: r.started_at,
    seconds: Math.round(Number(r.duration_seconds || 0)),
    caller: r.customer_number || null,
    endedReason: r.ended_reason || null,
    outcome: classifyCall(r, bookedIds),
    summary: r.summary || null,
    opening: r.caller_opening || null, // the caller's first line (Vapi summaries are off)
    shop: shopInfo(businesses[r.business_id]),
  }));
  const counts = Object.fromEntries(Object.keys(OUTCOMES).map(k => [k, calls.filter(c => c.outcome === k).length]));
  return { period, calls, counts, outcomes: OUTCOMES, truncated: rows.length === MAX_CALLS, warnings };
}

async function loadCall(id) {
  const { data: row, error } = await supabase.from('call_log')
    .select('call_id, business_id, customer_number, started_at, duration_seconds, ended_reason, summary, transcript, recording_url')
    .eq('call_id', id).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  const [businesses, booked] = await Promise.all([loadBusinesses(), bookingsForCalls([row.call_id])]);
  const booking = booked[row.call_id] || null;
  return {
    id: row.call_id,
    startedAt: row.started_at,
    seconds: Math.round(Number(row.duration_seconds || 0)),
    caller: row.customer_number || null,
    endedReason: row.ended_reason || null,
    outcome: classifyCall(row, new Set(booking ? [row.call_id] : [])),
    summary: row.summary || null,
    transcript: row.transcript || null,
    hasRecording: !!row.recording_url,
    booking: booking && {
      customer: booking.customer_name, service: (booking.service_ids || []).join(' + '),
      date: booking.appointment_date, time: booking.appointment_time, status: booking.status,
    },
    shop: shopInfo(businesses[row.business_id]),
  };
}

// A fresh signed link to the call's recording, or null if Vapi doesn't have it
async function signedRecordingUrl(callId) {
  if (!process.env.VAPI_API_KEY) return null;
  const res = await axios.get(`https://api.vapi.ai/call/${encodeURIComponent(callId)}/mono-recording`, {
    headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` },
    maxRedirects: 0, validateStatus: () => true, timeout: 15000,
  });
  const loc = res.headers && res.headers.location;
  if (res.status >= 300 && res.status < 400 && /^https:\/\//.test(loc || '')) return loc;
  if (res.status === 404) return null;
  throw new Error(`Vapi answered ${res.status}`);
}

function mountCallRoutes(router, requireAdmin) {
  router.get('/admin/calls/:id/recording', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = req.params.id;
    if (!/^[\w-]{6,80}$/.test(id)) return res.status(404).send('Recording not found.');
    try {
      // Only calls we logged, so this can't be used to fetch anything else from Vapi
      const { data: row, error } = await supabase.from('call_log').select('call_id, started_at').eq('call_id', id).maybeSingle();
      if (error) throw error;
      if (!row) return res.status(404).send('Recording not found.');
      const url = await signedRecordingUrl(id);
      if (!url) return res.status(404).send('Vapi no longer has this recording (it keeps calls for 14 days).');
      if (req.query.download !== '1') return res.redirect(302, url);
      const file = await axios.get(url, { responseType: 'stream', timeout: 60000 });
      const day = String(row.started_at || '').slice(0, 10);
      res.set('Content-Type', 'audio/wav');
      if (file.headers['content-length']) res.set('Content-Length', file.headers['content-length']);
      res.set('Content-Disposition', `attachment; filename="bimbly-call-${day}-${id.slice(0, 8)}.wav"`);
      file.data.on('error', () => res.destroy());
      file.data.pipe(res);
    } catch (err) {
      log.error('GET /admin/calls/:id/recording error:', err.message);
      if (!res.headersSent) res.status(502).send('Couldn’t get the recording from Vapi. Try again in a minute.');
    }
  });

  router.get('/admin/api/calls', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await loadCalls(String(req.query.period || 'this_month')));
    } catch (err) {
      log.error('GET /admin/api/calls error:', err.message);
      res.status(500).json({ error: 'Couldn’t load the calls just now. Try again in a minute.' });
    }
  });

  router.get('/admin/api/calls/:id', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!/^[\w-]{6,80}$/.test(req.params.id)) return res.status(404).json({ error: 'Call not found.' });
    try {
      const call = await loadCall(req.params.id);
      if (!call) return res.status(404).json({ error: 'Call not found.' });
      res.json(call);
    } catch (err) {
      log.error('GET /admin/api/calls/:id error:', err.message);
      res.status(500).json({ error: 'Couldn’t load this call. Try again in a minute.' });
    }
  });
}

module.exports = { mountCallRoutes, classifyCall, loadCalls, loadCall, signedRecordingUrl, OUTCOMES };
