'use strict';
const log = require('./log');

/**
 * callLog — one row per AI phone call (table call_log), with what Vapi charged for it.
 *
 * Filled two ways, both idempotent (upsert by Vapi call id):
 *   - recordCall(): from the end-of-call-report webhook, as each call ends
 *   - syncFromVapi(): pulls calls from Vapi's API that the log doesn't have yet
 *     (webhook missed, or calls from before the log existed). Vapi keeps call
 *     history only for a short time, so the log is the long-term record.
 * The admin console reads it for calls, minutes and Vapi cost per shop.
 */

const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const VAPI_BASE = 'https://api.vapi.ai';
const SYNC_EVERY_MS = 5 * 60 * 1000;
const VAPI_HISTORY_DAYS = 13; // plan keeps 14 days
let lastSync = 0;

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

// A Vapi call object (API) or an end-of-call-report message → a call_log row
function toRow(src, assistantToBusiness = {}) {
  if (!src) return null;
  const call = src.call || src;
  const id = call.id || src.id;
  if (!id) return null;
  const assistantId = call.assistantId || (src.assistant && src.assistant.id) || null;
  const startedAt = src.startedAt || call.startedAt || null;
  const endedAt = src.endedAt || call.endedAt || null;
  let seconds = num(src.durationSeconds);
  if (!seconds && startedAt && endedAt) seconds = Math.max(0, (new Date(endedAt) - new Date(startedAt)) / 1000);
  const breakdown = src.costBreakdown || call.costBreakdown || null;
  const artifact = src.artifact || call.artifact || {};
  const analysis = src.analysis || call.analysis || {};
  const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    call_id: id,
    business_id: assistantToBusiness[assistantId] || null,
    assistant_id: assistantId,
    customer_number: (src.customer && src.customer.number) || (call.customer && call.customer.number) || null,
    started_at: startedAt,
    ended_at: endedAt,
    duration_seconds: Math.round(seconds * 10) / 10,
    ended_reason: src.endedReason || call.endedReason || null,
    vapi_cost_usd: num(src.cost != null ? src.cost : call.cost) || num(breakdown && breakdown.total),
    cost_breakdown: breakdown,
    transcript: text(artifact.transcript) || text(src.transcript) || text(call.transcript),
    summary: text(analysis.summary) || text(src.summary) || text(call.summary),
    recording_url: text(artifact.recordingUrl) || text(src.recordingUrl) || text(call.recordingUrl),
    updated_at: new Date().toISOString(),
  };
}

async function assistantMap() {
  const { data, error } = await supabase.from('businesses').select('id, vapi_assistant_id').not('vapi_assistant_id', 'is', null);
  if (error) throw error;
  return Object.fromEntries((data || []).map(b => [b.vapi_assistant_id, b.id]));
}

// From the webhook. businessId is already known there. Never throws.
async function recordCall(message, businessId) {
  try {
    const row = toRow(message);
    if (!row || !row.started_at) return;
    if (businessId) row.business_id = businessId;
    const { error } = await supabase.from('call_log').upsert(row);
    if (error) throw error;
  } catch (err) {
    log.error('call_log write failed:', err.message);
  }
}

// Pull ended calls from Vapi since the newest one in the log (Vapi keeps about 14 days).
// Returns how many rows were written. Throttled unless force.
// backfill: look back the whole 13 days Vapi keeps (fills transcripts on older rows)
async function syncFromVapi({ force = false, maxPages = 10, backfill = false } = {}) {
  if (!process.env.VAPI_API_KEY) return 0;
  if (!force && Date.now() - lastSync < SYNC_EVERY_MS) return 0;
  lastSync = Date.now();

  const { data: newest } = await supabase.from('call_log').select('started_at').order('started_at', { ascending: false }).limit(1);
  // Vapi's plan keeps only 14 days of call history (older dates are a 400), so never look further back
  const earliest = Date.now() - VAPI_HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const fromNewest = !backfill && newest && newest[0] && newest[0].started_at
    ? new Date(newest[0].started_at).getTime() - 60 * 60 * 1000 // overlap an hour: late cost updates
    : earliest;
  const since = new Date(Math.max(earliest, fromNewest));
  const map = await assistantMap();
  const headers = { Authorization: `Bearer ${process.env.VAPI_API_KEY}` };

  let written = 0;
  let before = null;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ limit: '100', createdAtGt: since.toISOString() });
    if (before) params.set('createdAtLt', before);
    const { data: calls } = await axios.get(`${VAPI_BASE}/call?${params}`, { headers, timeout: 20000 });
    if (!Array.isArray(calls) || !calls.length) break;
    const rows = calls.filter(c => c.endedAt).map(c => toRow(c, map)).filter(Boolean);
    if (rows.length) {
      const { error } = await supabase.from('call_log').upsert(rows);
      if (error) throw error;
      written += rows.length;
    }
    if (calls.length < 100) break;
    before = calls[calls.length - 1].createdAt;
  }
  return written;
}

module.exports = { toRow, recordCall, syncFromVapi };
