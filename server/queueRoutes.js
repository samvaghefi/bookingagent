'use strict';
const log = require('./log');

// Walk-in queue, public: the check-in form (/q/:businessId) and the live
// "your place in line" page (/line/:token).

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const notificationService = require('./notificationService');
const queueStatusPage = require('./queueStatusPage');
const queueCheckinPage = require('./queueCheckinPage');
const availability = require('./availabilityService');
const { customerUrl } = require('./appUrl');
const queueService = require('./queueService');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── Walk-in Queue (public) ────────────────────────────────────────────────────
// GET /q/:businessId — mobile form for customers to join the queue
router.get('/q/:businessId', async (req, res) => {
  const { data: business, error } = await supabase
    .from('businesses')
    .select('name, address, logo_url, queue_enabled, team_members, barbers')
    .eq('id', req.params.businessId)
    .single();

  if (error || !business) return res.status(404).send('Business not found.');
  if (!business.queue_enabled) {
    return res.status(403).send('Walk-in queue is not enabled for this business.');
  }
  const services = await loadCheckinServices(req.params.businessId);
  res.send(queueCheckinPage.page(business, services, '/q/' + req.params.businessId));
});

// The shop's menu for the walk-in form (dropdown + who does what)
async function loadCheckinServices(businessId) {
  const { data, error } = await supabase
    .from('services')
    .select('name, category, subcategory, sort_order, staff_roles, staff_members, is_active')
    .eq('business_id', businessId);
  if (error) throw error;
  return data || [];
}

// POST /q/:businessId — submit walk-in queue entry
router.post('/q/:businessId', async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('name, queue_enabled, twilio_phone, team_members, barbers')
      .eq('id', req.params.businessId)
      .single();
    if (error || !business) return res.status(404).json({ error: 'Business not found.' });
    if (!business.queue_enabled) return res.status(403).json({ error: 'Queue is not enabled.' });

    // Services from the menu (at least one), team member optional and able to do them
    const services = await loadCheckinServices(req.params.businessId);
    const checked = queueCheckinPage.checkinInput(req.body || {}, services, availability.normalizeMembers(business));
    if (checked.error) return res.status(400).json({ error: checked.error });
    const { customerName, customerPhone, service, preferredBarber } = checked.value;
    const result = await queueService.joinQueue(req.params.businessId, {
      customerName, customerPhone, service, preferredBarber,
    });
    // Their live "place in line" page, texted to them and opened right away by the form
    const token = result.entry.queue_status_token;
    const statusUrl = token ? customerUrl(`/line/${token}`) : null;
    if (statusUrl && business.twilio_phone) {
      await notificationService.sendQueueJoinedSMS({
        customerPhone, customerName, businessName: business.name, position: result.position, url: statusUrl, fromPhone: business.twilio_phone,
      });
    }
    res.json({ position: result.position, statusUrl }); // not the row: it has their phone number
  } catch (err) {
    log.error('POST /q/:businessId error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Walk-in "your place in line" page (public, by unguessable token) ─────────
router.get('/line/:token', async (req, res) => {
  try {
    const found = await queueService.statusByToken(req.params.token);
    if (!found) return res.status(404).send('This link is not valid. Please ask at the front desk.');
    const { data: business } = await supabase.from('businesses').select('name, address, logo_url').eq('id', found.entry.business_id).single();
    res.set('Cache-Control', 'no-store').send(queueStatusPage.page(business || {}, req.params.token));
  } catch (err) {
    log.error('GET /line/:token error:', err.message);
    res.status(500).send('Something went wrong. Please ask at the front desk.');
  }
});

router.get('/line/:token/data', async (req, res) => {
  try {
    const found = await queueService.statusByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store').json(queueStatusPage.queueView(found.queue, found.entry));
  } catch (err) {
    log.error('GET /line/:token/data error:', err.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;
