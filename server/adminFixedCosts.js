'use strict';
const log = require('./log');

/**
 * Fixed monthly costs in the admin console (Fixed costs tab): what running Bimbly
 * costs whatever the number of calls (Render, Supabase, SendGrid, Vapi plan, …).
 * adminStats.fixedCostsFor() spreads them over the report period; Overview profit
 * is after them, and the pricing calculator starts from their monthly total.
 *
 *   GET    /admin/api/fixed-costs
 *   POST   /admin/api/fixed-costs       { name, amount, currency, startedOn, endedOn?, note? }
 *   PUT    /admin/api/fixed-costs/:id   same fields
 *   DELETE /admin/api/fixed-costs/:id
 */

const { createClient } = require('@supabase/supabase-js');
const { DateTime } = require('luxon');
const { TZ } = require('./adminStats');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = 'id, name, amount, currency, started_on, ended_on, note, created_at';

const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && DateTime.fromISO(v).isValid;

// Request body → row, or { error, field }
function validateFixedCost(body = {}, now = DateTime.now().setZone(TZ)) {
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name) return { error: 'Give the cost a name, like “Render”.', field: 'name' };
  if (name.length > 80) return { error: 'Keep the name under 80 characters.', field: 'name' };

  const raw = typeof body.amount === 'string' ? body.amount.replace(/[$,\s]/g, '') : body.amount;
  const amount = Number(raw);
  if (raw === '' || raw == null || !Number.isFinite(amount) || amount < 0) return { error: 'Enter what it costs per month, like 25 or 19.99.', field: 'amount' };
  if (amount > 100000) return { error: 'That’s more than $100,000 a month. Check the amount.', field: 'amount' };

  const currency = body.currency === 'USD' ? 'USD' : body.currency == null || body.currency === 'CAD' ? 'CAD' : null;
  if (!currency) return { error: 'Currency must be CAD or USD.', field: 'currency' };

  const startedOn = body.startedOn || now.startOf('month').toISODate();
  if (!isDate(startedOn)) return { error: 'Pick the date you started paying.', field: 'startedOn' };
  const endedOn = body.endedOn || null;
  if (endedOn && !isDate(endedOn)) return { error: 'Pick the date you stopped paying, or leave it empty.', field: 'endedOn' };
  if (endedOn && endedOn < startedOn) return { error: 'The stop date is before the start date.', field: 'endedOn' };

  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  return { value: { name, amount: Math.round(amount * 100) / 100, currency, started_on: startedOn, ended_on: endedOn, note } };
}

const toJson = r => ({
  id: r.id, name: r.name, amount: Number(r.amount), currency: r.currency,
  startedOn: r.started_on, endedOn: r.ended_on, note: r.note,
});

function mountFixedCostRoutes(router, requireAdmin) {
  const fail = (res, where) => err => {
    log.error(`${where} error:`, err.message);
    res.status(500).json({ error: 'Couldn’t save that just now. Try again in a minute.' });
  };
  const needsJson = (req, res) => {
    if (req.is('application/json')) return false;
    res.status(415).json({ error: 'Send JSON.' });
    return true;
  };

  router.get('/admin/api/fixed-costs', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { data, error } = await supabase.from('admin_fixed_costs').select(COLUMNS).order('started_on', { ascending: true }).order('created_at', { ascending: true });
      if (error) throw error;
      res.json({ costs: (data || []).map(toJson) });
    } catch (err) {
      log.error('GET /admin/api/fixed-costs error:', err.message);
      res.status(500).json({ error: 'Couldn’t load your fixed costs. Try again in a minute.' });
    }
  });

  router.post('/admin/api/fixed-costs', requireAdmin, async (req, res) => {
    if (needsJson(req, res)) return;
    const v = validateFixedCost(req.body);
    if (v.error) return res.status(400).json(v);
    try {
      const { data, error } = await supabase.from('admin_fixed_costs').insert(v.value).select(COLUMNS).single();
      if (error) throw error;
      log.info(`Admin ${req.admin.email}: added fixed cost ${data.name}`);
      res.status(201).json({ cost: toJson(data) });
    } catch (err) { fail(res, 'POST /admin/api/fixed-costs')(err); }
  });

  router.put('/admin/api/fixed-costs/:id', requireAdmin, async (req, res) => {
    if (needsJson(req, res)) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Cost not found.' });
    const v = validateFixedCost(req.body);
    if (v.error) return res.status(400).json(v);
    try {
      const { data, error } = await supabase.from('admin_fixed_costs')
        .update({ ...v.value, updated_at: new Date().toISOString() }).eq('id', req.params.id).select(COLUMNS).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Cost not found.' });
      res.json({ cost: toJson(data) });
    } catch (err) { fail(res, 'PUT /admin/api/fixed-costs/:id')(err); }
  });

  router.delete('/admin/api/fixed-costs/:id', requireAdmin, async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Cost not found.' });
    try {
      const { data, error } = await supabase.from('admin_fixed_costs').delete().eq('id', req.params.id).select('id, name').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Cost not found.' });
      log.info(`Admin ${req.admin.email}: removed fixed cost ${data.name}`);
      res.json({ success: true });
    } catch (err) { fail(res, 'DELETE /admin/api/fixed-costs/:id')(err); }
  });
}

module.exports = { mountFixedCostRoutes, validateFixedCost };
