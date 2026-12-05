'use strict';
const log = require('./log');

const { phoneKey, statsByClient } = require('./clientService');
const { DateTime } = require('luxon');
const { fetchAll } = require('./fetchAll');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const authMiddleware = require('./authMiddleware');

const router   = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── CSV helpers ───────────────────────────────────────────────────────────────

function escapeCell(value) {
  const str = value == null ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function toCSV(headers, rows) {
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(','));
  }
  return lines.join('\n');
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// ── Plan gate ─────────────────────────────────────────────────────────────────

async function requireExportPlan(req, res, next) {
  const { data: business } = await supabase
    .from('businesses')
    .select('plan, booking_slug')
    .eq('id', req.business.id)
    .single();

  if (!business || business.plan === 'solo') {
    return res.status(403).json({ error: 'CSV export requires a Starter or Pro plan. Please upgrade.' });
  }

  req.exportBusiness = business;
  next();
}

// ── GET /api/export/bookings ──────────────────────────────────────────────────

router.get('/api/export/bookings', authMiddleware, requireExportPlan, async (req, res) => {
  try {
    const { data: bookings } = await fetchAll(() => supabase
      .from('bookings')
      .select('appointment_date, appointment_time, customer_name, customer_phone, service_ids, preferred_barber, special_requests, deposit_status, reminder_sent, created_at')
      .eq('business_id', req.business.id)
      .order('appointment_date', { ascending: false })
      .order('appointment_time', { ascending: false }));

    const headers = ['Date', 'Time', 'Customer Name', 'Phone', 'Service', 'Team Member', 'Special Requests', 'Deposit Status', 'Reminder Sent', 'Created At'];

    const rows = (bookings || []).map(b => [
      b.appointment_date || '',
      (b.appointment_time || '').slice(0, 5), // HH:MM
      b.customer_name || '',
      b.customer_phone || '',
      Array.isArray(b.service_ids) ? b.service_ids.join('; ') : (b.service_ids || ''),
      b.preferred_barber || '',
      b.special_requests || '',
      b.deposit_status || '',
      b.reminder_sent ? 'Yes' : 'No',
      b.created_at ? b.created_at.slice(0, 10) : '',
    ]);

    const slug     = req.exportBusiness.booking_slug || req.business.id;
    const filename = `bookings-${slug}-${today()}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(toCSV(headers, rows));
  } catch (err) {
    log.error('GET /api/export/bookings error:', err.message);
    res.status(500).json({ error: 'Export failed.' });
  }
});

// ── GET /api/export/clients ───────────────────────────────────────────────────

router.get('/api/export/clients', authMiddleware, requireExportPlan, async (req, res) => {
  try {
    const [{ data: clients }, { data: bookings }] = await Promise.all([
      supabase.from('clients').select('*').eq('business_id', req.business.id).order('name'),
      fetchAll(() => supabase.from('bookings')
        .select('customer_name, customer_phone, appointment_date, service_ids, preferred_barber, status')
        .eq('business_id', req.business.id)),
    ]);

    // Per client (people can share a phone; matched by name then). Only past, kept bookings are visits.
    const now = DateTime.now().setZone(req.business.timezone || 'America/Toronto');
    const stats = statsByClient(clients || [], bookings || [], (now.isValid ? now : DateTime.now().setZone('America/Toronto')).toISODate());

    const headers = ['Name', 'Phone', 'Total Visits', 'Last Visit', 'Preferred Service', 'Preferred Team Member', 'Tags', 'Notes', 'Created At'];

    const rows = (clients || []).map(c => {
      const s = stats[c.id] || { visit_count: 0, last_visit: null, preferred_service: null, preferred_barber: null };
      return [
        c.name || '',
        c.phone || '',
        String(s.visit_count),
        s.last_visit || '',
        s.preferred_service || '',
        s.preferred_barber || '',
        Array.isArray(c.tags) ? c.tags.join(';') : (c.tags || ''),
        c.notes || '',
        c.created_at ? c.created_at.slice(0, 10) : '',
      ];
    });

    const slug     = req.exportBusiness.booking_slug || req.business.id;
    const filename = `clients-${slug}-${today()}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(toCSV(headers, rows));
  } catch (err) {
    log.error('GET /api/export/clients error:', err.message);
    res.status(500).json({ error: 'Export failed.' });
  }
});

module.exports = router;
