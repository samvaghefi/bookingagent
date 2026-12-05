'use strict';

// Owner-only operations called with the x-admin-key header (ADMIN_SECRET):
// Vapi assistant/template maintenance, Twilio number release, resending the
// welcome email, research reports, and an end-to-end provisioning test.
// The admin console (/admin) lives in adminRoutes.js.

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { sendWelcomeEmail, sendInternalSignupNotification } = require('./notificationService');
const { createBusiness } = require('./signupService');
const { provisionPhoneNumber, releasePhoneNumber } = require('./twilioProvisioningService');
const { createVapiAssistant, deleteVapiAssistant } = require('./vapiService');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── POST /admin/generate-research-report ──────────────────────────────────────
// Triggers a one-time deep competitor research report (3-5 min, async).
// Immediately returns 202; report emails to vaghefi@gmail.com when done.
router.post('/admin/generate-research-report', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden — missing or invalid x-admin-key' });
  }

  const startTime = Date.now();
  console.log(`[research-report] Starting at ${new Date().toISOString()}`);

  // Fire and forget — don't await so response returns immediately
  const { generateResearchReport } = require('../competitor-monitor/researchReport');
  generateResearchReport()
    .then(() => console.log(`[research-report] Completed in ${Math.round((Date.now() - startTime) / 1000)}s`))
    .catch(err => console.error('[research-report] Failed:', err.message));

  return res.json({
    status: 'generating',
    message: 'This report takes approximately 15-20 minutes to generate. You will receive an email at vaghefi@gmail.com when complete.',
  });
});





// ── GET /admin/vapi-assistants ─────────────────────────────────────────────────
// Lists all Vapi assistants (id + name only).
router.get('/admin/vapi-assistants', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    const { data } = await axios.get('https://api.vapi.ai/assistant?limit=100', {
      headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` },
      timeout: 15000,
    });
    const list = Array.isArray(data) ? data : (data.results || data.data || []);
    return res.json(list.map(a => ({ id: a.id, name: a.name, createdAt: a.createdAt })));
  } catch (err) {
    const msg = err.response ? `Vapi ${err.response.status}: ${JSON.stringify(err.response.data)}` : err.message;
    return res.status(500).json({ error: msg });
  }
});

// ── DELETE /admin/vapi-assistants/:id ──────────────────────────────────────────
// Deletes a specific Vapi assistant by ID.
router.delete('/admin/vapi-assistants/:id', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    await axios.delete(`https://api.vapi.ai/assistant/${req.params.id}`, {
      headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` },
      timeout: 15000,
    });
    return res.json({ ok: true, deleted: req.params.id });
  } catch (err) {
    const msg = err.response ? `Vapi ${err.response.status}: ${JSON.stringify(err.response.data)}` : err.message;
    return res.status(500).json({ error: msg });
  }
});

// ── POST /admin/release-twilio-numbers ─────────────────────────────────────────
// Verifies numbers are not in the businesses table, then releases them from Twilio.
router.post('/admin/release-twilio-numbers', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { numbers } = req.body; // array of E.164 strings, e.g. ["+14373678615"]
  if (!Array.isArray(numbers) || numbers.length === 0) {
    return res.status(400).json({ error: 'numbers must be a non-empty array.' });
  }

  const results = [];
  try {
    const { createClient } = require('@supabase/supabase-js');
    const twilio = require('twilio');
    const sbClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
    const twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

    for (const num of numbers) {
      // Safety check: ensure no business is using this number
      const { data: inUse } = await sbClient
        .from('businesses')
        .select('id, name')
        .eq('twilio_phone', num)
        .maybeSingle();

      if (inUse) {
        results.push({ number: num, status: 'skipped', reason: `In use by business "${inUse.name}" (${inUse.id})` });
        continue;
      }

      // Look up the Twilio SID for this number and release it
      const records = await twilioClient.incomingPhoneNumbers.list({ phoneNumber: num, limit: 1 });
      if (!records.length) {
        results.push({ number: num, status: 'not_found', reason: 'Number not found in Twilio account' });
        continue;
      }

      await twilioClient.incomingPhoneNumbers(records[0].sid).remove();
      results.push({ number: num, status: 'released', sid: records[0].sid });
      console.log(`Admin released Twilio number: ${num} (${records[0].sid})`);
    }

    res.json({ ok: true, results });
  } catch (err) {
    console.error('/admin/release-twilio-numbers error:', err.message);
    res.status(500).json({ error: err.message, results });
  }
});

// ── POST /admin/patch-vapi-voice ───────────────────────────────────────────────
// One-shot: sets the voiceId on the Vapi template assistant, keeping other voice settings.
router.post('/admin/patch-vapi-voice', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    const TEMPLATE_ID = '3f7183f9-4796-4104-8b08-015a4d675792';
    const headers = { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' };

    // Fetch current voice settings
    const { data: current } = await axios.get(`https://api.vapi.ai/assistant/${TEMPLATE_ID}`, { headers, timeout: 15000 });
    const updatedVoice = { ...current.voice, voiceId: (req.body && req.body.voiceId) || 'AZnzlk1XvdvUeBnXmlld' };

    await axios.patch(`https://api.vapi.ai/assistant/${TEMPLATE_ID}`, { voice: updatedVoice }, { headers, timeout: 15000 });

    // Confirm
    const { data: updated } = await axios.get(`https://api.vapi.ai/assistant/${TEMPLATE_ID}`, { headers, timeout: 15000 });
    return res.json({ ok: true, voice: updated.voice });
  } catch (err) {
    const msg = err.response ? `Vapi ${err.response.status}: ${JSON.stringify(err.response.data)}` : err.message;
    return res.status(500).json({ error: msg });
  }
});

// ── POST /admin/patch-vapi-transcriber ─────────────────────────────────────────
// One-shot: sets the transcriber on the Vapi template assistant.
router.post('/admin/patch-vapi-transcriber', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    const TEMPLATE_ID = '3f7183f9-4796-4104-8b08-015a4d675792';
    const transcriber = req.body && req.body.transcriber
      ? req.body.transcriber
      : { provider: 'deepgram', model: 'nova-2', language: 'multi' };

    await axios.patch(
      `https://api.vapi.ai/assistant/${TEMPLATE_ID}`,
      { transcriber },
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );

    // Fetch back to confirm
    const { data } = await axios.get(
      `https://api.vapi.ai/assistant/${TEMPLATE_ID}`,
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` }, timeout: 15000 }
    );
    return res.json({ ok: true, transcriber: data.transcriber });
  } catch (err) {
    const msg = err.response ? `Vapi ${err.response.status}: ${JSON.stringify(err.response.data)}` : err.message;
    return res.status(500).json({ error: msg });
  }
});

// ── POST /admin/patch-vapi-template ────────────────────────────────────────────
// Rewrites the Vapi template assistant's system prompt from vapi-system-prompt.txt.
// Run once to fix a corrupted template. Requires x-admin-key header.
router.post('/admin/patch-vapi-template', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    const fs = require('fs');
    const path = require('path');
    const TEMPLATE_ID = '3f7183f9-4796-4104-8b08-015a4d675792';

    // 1. Fetch current template
    const { data: current } = await axios.get(
      `https://api.vapi.ai/assistant/${TEMPLATE_ID}`,
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` }, timeout: 15000 }
    );

    // 2. Load canonical prompt from disk
    const canonicalPrompt = fs.readFileSync(
      path.join(__dirname, '..', 'vapi-system-prompt.txt'), 'utf8'
    );

    // 3. Replace system message with canonical version
    const messages = (current.model && current.model.messages) || [];
    const sysMsgIndex = messages.findIndex(m => m.role === 'system');
    const updatedMessages = [...messages];
    if (sysMsgIndex >= 0) {
      updatedMessages[sysMsgIndex] = { ...messages[sysMsgIndex], content: canonicalPrompt };
    } else {
      updatedMessages.unshift({ role: 'system', content: canonicalPrompt });
    }

    // 4. Patch the template
    await axios.patch(
      `https://api.vapi.ai/assistant/${TEMPLATE_ID}`,
      { model: { ...current.model, messages: updatedMessages } },
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );

    return res.json({ ok: true, message: 'Template system prompt updated from vapi-system-prompt.txt' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /admin/vapi-template ──────────────────────────────────────────────
// Returns the current system prompt of the Vapi template assistant.
// Requires header: x-admin-key matching ADMIN_SECRET env var.
router.get('/admin/vapi-template', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const axios = require('axios');
    const r = await axios.get(
      `https://api.vapi.ai/assistant/3f7183f9-4796-4104-8b08-015a4d675792`,
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}` }, timeout: 15000 }
    );
    const messages = (r.data.model && r.data.model.messages) || [];
    const sys = messages.find(m => m.role === 'system');
    return res.json({
      assistantId: r.data.id,
      assistantName: r.data.name,
      systemPrompt: sys ? sys.content : null,
      transcriber: r.data.transcriber || null,
      voice: r.data.voice || null,
      allFields: Object.keys(r.data),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /admin/resend-welcome ────────────────────────────────────────────────
// Re-sends the welcome email for one business (e.g. after an email outage).
// Header: x-admin-key = ADMIN_SECRET. Body: { "businessId": "..." } or { "email": "..." }
router.post('/admin/resend-welcome', express.json(), async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const { businessId, email } = req.body || {};
  if (!businessId && !email) return res.status(400).json({ error: 'businessId or email is required' });

  let query = supabase.from('businesses').select('*');
  query = businessId ? query.eq('id', businessId) : query.eq('email', String(email).trim().toLowerCase());
  const { data: business, error } = await query.single();
  if (error || !business) return res.status(404).json({ error: 'Business not found' });
  if (!business.is_active) return res.status(409).json({ error: 'Business has not completed checkout' });

  const sent = await sendWelcomeEmail(business);
  return res.status(sent ? 200 : 502).json({ sent, to: business.email });
});

// ── POST /admin/test-provisioning ─────────────────────────────────────────────
// Bypasses Stripe and tests the full Twilio + Vapi provisioning chain.
// Requires header: x-admin-key matching ADMIN_SECRET env var.
// Required env vars:
//   ADMIN_SECRET — any long random string, set in Render env vars
router.post('/admin/test-provisioning', express.json(), async (req, res) => {
  // Auth check
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden — missing or invalid x-admin-key' });
  }

  const {
    businessName = `Test Shop ${Date.now()}`,
    ownerName    = 'Test Owner',
    email        = `test+${Date.now()}@test.bimblyai.com`,
    phone        = '+14165550001',
    businessType = 'barbershop',
    plan         = 'solo',
    city         = 'Toronto',
    province     = 'ON',
    cleanup      = false,
  } = req.body || {};

  const steps = {};
  const errors = [];

  let businessId    = null;
  let twilioPhone   = null;
  let vapiAssistantId = null;

  console.log(`🧪 Test provisioning started: ${businessName} (${email})`);

  // Step a: Create business
  try {
    const biz = await createBusiness({ businessName, ownerName, email, phone, businessType, plan });
    businessId = biz.id;
    steps.businessCreated = { id: biz.id, name: biz.name };
    console.log(`  ✅ Business created: ${biz.id}`);
  } catch (err) {
    errors.push({ step: 'businessCreated', error: err.message });
    console.error('  ❌ Business creation failed:', err.message);
    return res.json({ success: false, steps, errors });
  }

  // Step b: Provision Twilio phone number
  try {
    const biz = { id: businessId, name: businessName, email };
    twilioPhone = await provisionPhoneNumber(biz, city, province);
    steps.twilioProvisioned = { phoneNumber: twilioPhone };
    console.log(`  ✅ Twilio provisioned: ${twilioPhone}`);
  } catch (err) {
    errors.push({ step: 'twilioProvisioned', error: err.message });
    console.error('  ❌ Twilio provisioning failed:', err.message);
    // Cleanup business
    await supabase.from('businesses').delete().eq('id', businessId);
    return res.json({ success: false, steps, errors });
  }

  // Step c: Create Vapi assistant
  try {
    const biz = { id: businessId, name: businessName, email, twilio_phone: twilioPhone, plan };
    vapiAssistantId = await createVapiAssistant(biz);
    steps.vapiCreated = { assistantId: vapiAssistantId };
    console.log(`  ✅ Vapi assistant created: ${vapiAssistantId}`);
  } catch (err) {
    errors.push({ step: 'vapiCreated', error: err.message });
    console.error('  ❌ Vapi creation failed:', err.message);
    // Rollback Twilio + business
    try { await releasePhoneNumber(twilioPhone); } catch (e) { console.warn('Rollback Twilio failed:', e.message); }
    await supabase.from('businesses').delete().eq('id', businessId);
    return res.json({ success: false, steps, errors });
  }

  // Step d+e: Update Supabase record
  try {
    const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await supabase.from('businesses').update({
      twilio_phone: twilioPhone,
      vapi_assistant_id: vapiAssistantId,
      is_active: true,
      subscription_status: 'trial',
      trial_ends_at: trialEndsAt,
    }).eq('id', businessId);
    steps.supabaseUpdated = true;
    console.log('  ✅ Supabase updated');
  } catch (err) {
    errors.push({ step: 'supabaseUpdated', error: err.message });
    console.error('  ❌ Supabase update failed:', err.message);
  }

  // Step f: Welcome email
  try {
    const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const biz = { id: businessId, name: businessName, email, phone, plan, twilio_phone: twilioPhone, vapi_assistant_id: vapiAssistantId, trial_ends_at: trialEndsAt };
    await sendWelcomeEmail(biz);
    steps.welcomeEmailSent = true;
    console.log('  ✅ Welcome email sent');
  } catch (err) {
    errors.push({ step: 'welcomeEmailSent', error: err.message });
    console.error('  ❌ Welcome email failed:', err.message);
  }

  // Step g: Internal notification
  try {
    const biz = { id: businessId, name: businessName, owner_name: ownerName, email, phone, business_type: businessType, plan, twilio_phone: twilioPhone, vapi_assistant_id: vapiAssistantId };
    await sendInternalSignupNotification(biz);
    steps.internalNotificationSent = true;
    console.log('  ✅ Internal notification sent');
  } catch (err) {
    errors.push({ step: 'internalNotificationSent', error: err.message });
    console.error('  ❌ Internal notification failed:', err.message);
  }

  // Step h: Schedule cleanup
  if (cleanup) {
    steps.cleanupScheduled = true;
    setTimeout(async () => {
      console.log('🧹 Running test cleanup...');
      try {
        if (vapiAssistantId) await deleteVapiAssistant(vapiAssistantId);
        console.log('  ✅ Vapi assistant deleted');
      } catch (e) { console.warn('  ⚠️  Vapi cleanup failed:', e.message); }
      try {
        if (twilioPhone) await releasePhoneNumber(twilioPhone);
        console.log('  ✅ Twilio number released');
      } catch (e) { console.warn('  ⚠️  Twilio cleanup failed:', e.message); }
      try {
        if (businessId) await supabase.from('businesses').delete().eq('id', businessId);
        console.log('  ✅ Business record deleted');
      } catch (e) { console.warn('  ⚠️  Supabase cleanup failed:', e.message); }
      console.log('🧹 Test cleanup complete');
    }, 5000);
  } else {
    steps.cleanupScheduled = false;
  }

  const success = errors.length === 0;
  console.log(`🧪 Test provisioning ${success ? 'PASSED ✅' : 'FAILED ❌'} (${errors.length} errors)`);
  res.json({ success, steps, errors });
});

module.exports = router;
