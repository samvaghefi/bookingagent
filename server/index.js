require('dotenv').config();
// Required env vars (Intel portal):
//   INTEL_USERNAME        — username for /intel login
//   INTEL_PASSWORD        — password for /intel login
//   INTEL_SESSION_SECRET  — random string to sign session cookies
// Required env vars (provisioning):
//   VAPI_API_KEY           — Vapi API key for assistant management
// Required env vars (test mode):
//   TEST_MODE              — set to 'true' to use Stripe sandbox credentials
//   STRIPE_TEST_SECRET_KEY — Stripe test secret key (sk_test_...)
//   STRIPE_TEST_WEBHOOK_SECRET — Stripe test webhook signing secret
//   STRIPE_TEST_SOLO_PRICE_ID, STRIPE_TEST_STARTER_PRICE_ID, STRIPE_TEST_PRO_PRICE_ID
// Required env vars (admin):
//   ADMIN_SECRET           — secret header value for /admin/* endpoints
const express = require('express');
const path = require('path');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const { extractFromToolCall, extractBookingInfo, findBusiness, saveBooking } = require('./bookingService');
const { sendCustomerSMS, sendOwnerEmail, sendWelcomeEmail, sendInternalSignupNotification, sendPaymentFailedEmail } = require('./notificationService');
const { sendDueReminders, maybeScheduleReminder } = require('./reminderService');
const { getTokensFromCode, createCalendarEvent, getPrimaryCalendarEmail } = require('./calendarService');
const { bookedMessage, handleCheckAvailability, checkBeforeBooking, incompleteBookingMessage, handleLookupService, fillFromCall } = require('./callTools');
const { rememberAvailable, confirmedSlot, rememberCaller, callerDetails, countFailedBooking } = require('./callMemory');
const stripe = require('stripe')(
  process.env.TEST_MODE === 'true'
    ? process.env.STRIPE_TEST_SECRET_KEY
    : process.env.STRIPE_SECRET_KEY
);
const { createCheckoutSession, planForPriceId } = require('./billingService');
const { handleDepositCheckoutComplete } = require('./depositService');
const { createBusiness } = require('./signupService');
const { validateSignup } = require('./signupValidation');
const bcrypt = require('bcryptjs');
const { provisionPhoneNumber, releasePhoneNumber } = require('./twilioProvisioningService');
const { createVapiAssistant, updateVapiAssistant, attachPhoneNumber } = require('./vapiService');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const dashboardRoutes = require('./dashboardRoutes');
const authRoutes = require('./authRoutes');
const intelRoutes = require('./intelRoutes');
const queueService = require('./queueService');
const bookingPageRoutes = require('./bookingPageRoutes');
const logoRoutes = require('./logoRoutes');
const exportRoutes = require('./exportRoutes');
const calendarRoutes = require('./calendarRoutes');

const app = express();

// dashboard.bimblyai.com (APP_URL): "/" is the dashboard, "/login" signs in, and
// old Render page links forward there. Must run before every other route.
app.use(require('./appUrl').hostRouting());

// Security headers, and per-IP limits on public endpoints (see server/security.js)
const security = require('./security');
// Trust Render's reverse proxy: req.ip is the visitor and req.secure works (Secure cookies)
app.set('trust proxy', 1);
app.use(security.securityHeaders());
security.mountLimiters(app);

// ── CORS ──────────────────────────────────────────────────────────────────────
const corsOptions = {
  origin: [
    'https://bimblyai.com',
    'https://www.bimblyai.com',
    'http://localhost:3000',
    'http://localhost:8080'
  ],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
};
app.use(cors(corsOptions));
app.options(/(.*)/, cors(corsOptions));

// ── Provisioning: checkout.session.completed ─────────────────────────────────
async function handleCheckoutCompleted(session) {
  const businessId = session.metadata?.business_id;
  if (!businessId) {
    console.error('❌ No business_id in checkout session metadata');
    return;
  }

  const { data: business } = await supabase
    .from('businesses')
    .select('*')
    .eq('id', businessId)
    .single();

  if (!business) {
    console.error('❌ Business not found for checkout session:', businessId);
    return;
  }

  // Apply plan from Stripe metadata if missing on the record
  if (!business.plan && session.metadata?.plan) {
    business.plan = session.metadata.plan;
  }

  let twilioPhone = null;
  let vapiAssistantId = null;

  try {
    // 1. Provision Twilio phone number
    console.log('📞 Provisioning Twilio number for:', business.name);
    twilioPhone = await provisionPhoneNumber(business, business.city, business.province);

    // 2. Persist phone number before Vapi creation so the assistant config has it
    await supabase.from('businesses').update({ twilio_phone: twilioPhone }).eq('id', businessId);
    const businessWithPhone = { ...business, twilio_phone: twilioPhone };

    // 3. Create Vapi assistant
    console.log('🤖 Creating Vapi assistant for:', business.name);
    vapiAssistantId = await createVapiAssistant(businessWithPhone);

    // 3b. Register the number in Vapi and link it to the assistant, so calls get answered.
    //     Without this the number rings into Vapi with no assistant and callers hear busy.
    console.log('🔗 Linking phone number to assistant for:', business.name);
    await attachPhoneNumber(twilioPhone, vapiAssistantId, business.name);

    // 4. Fully activate the business
    const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await supabase.from('businesses').update({
      is_active: true,
      subscription_status: 'trial',
      trial_ends_at: trialEndsAt,
      stripe_customer_id: session.customer,
      stripe_subscription_id: session.subscription,
      twilio_phone: twilioPhone,
      vapi_assistant_id: vapiAssistantId,
    }).eq('id', businessId);

    // 5. Send welcome email and internal notification
    const fullyProvisioned = { ...businessWithPhone, vapi_assistant_id: vapiAssistantId, trial_ends_at: trialEndsAt };
    await sendWelcomeEmail(fullyProvisioned);
    await sendInternalSignupNotification(fullyProvisioned);

    console.log(`✅ Business fully provisioned: ${business.name} | Twilio: ${twilioPhone} | Vapi: ${vapiAssistantId}`);

  } catch (err) {
    console.error('❌ Provisioning failed for', business.name, ':', err.message);

    // Rollback: release Twilio number if Vapi creation failed partway through
    if (twilioPhone && !vapiAssistantId) {
      try {
        await releasePhoneNumber(twilioPhone);
        console.log('↩️  Rolled back Twilio number:', twilioPhone);
      } catch (rollbackErr) {
        console.error('❌ Rollback failed:', rollbackErr.message);
      }
    }

    // Mark as failed so it can be retried or investigated
    await supabase.from('businesses')
      .update({ subscription_status: 'provisioning_failed' })
      .eq('id', businessId);

    // Alert internal team
    await sendOwnerEmail(
      business,
      `Provisioning failed: ${business.name}`,
      `Provisioning failed for ${business.name} (${business.email}).

Error: ${err.message}

Business ID: ${businessId}

Check Render logs for full stack trace.`
    );
  }
}

// ── Stripe webhook (must be before express.json() to get raw body) ────────────
app.post('/billing/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.TEST_MODE === 'true'
    ? process.env.STRIPE_TEST_WEBHOOK_SECRET
    : process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  try {
    if (webhookSecret) {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } else {
      // No secret configured — parse the raw body directly (dev/test only)
      event = JSON.parse(req.body.toString());
      console.warn('⚠️  STRIPE_WEBHOOK_SECRET not set — skipping signature verification');
    }
  } catch (err) {
    console.error('❌ Stripe webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  console.log(`🔔 Stripe webhook: ${event.type}`);

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      if (session.metadata?.booking_id) {
        // deposit flow — booking_id present, business_id absent
        await handleDepositCheckoutComplete(session);
      } else {
        // billing flow — business_id present, booking_id absent
        await handleCheckoutCompleted(session);
      }
    }

    else if (event.type === 'customer.subscription.deleted') {
      const sub = event.data.object;
      await supabase.from('businesses')
        .update({ subscription_status: 'cancelled' })
        .eq('stripe_customer_id', sub.customer);
      console.log(`🚫 Subscription cancelled for customer: ${sub.customer}`);
    }

    else if (event.type === 'customer.subscription.updated') {
      const sub = event.data.object;
      // Map Stripe status → our status
      const statusMap = {
        active: 'active',
        trialing: 'trialing',
        past_due: 'past_due',
        canceled: 'cancelled',
        unpaid: 'past_due',
        paused: 'paused'
      };
      const newStatus = statusMap[sub.status] || sub.status;
      const updates = { subscription_status: newStatus };
      // Keep the plan in sync with the subscription's price (plan changes)
      const newPlan = planForPriceId(sub.items?.data?.[0]?.price?.id);
      if (newPlan) updates.plan = newPlan;
      await supabase.from('businesses')
        .update(updates)
        .eq('stripe_customer_id', sub.customer);
      console.log(`🔄 Subscription updated to "${newStatus}" for customer: ${sub.customer}`);
    }

    else if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object;
      await supabase.from('businesses')
        .update({ subscription_status: 'past_due' })
        .eq('stripe_customer_id', invoice.customer);

      // Notify business owner
      const { data: business } = await supabase.from('businesses')
        .select('email, name')
        .eq('stripe_customer_id', invoice.customer)
        .single();
      if (business) {
        await sendPaymentFailedEmail(business);
      }
      console.log(`⚠️  Payment failed for customer: ${invoice.customer}`);
    }
  } catch (err) {
    console.error('❌ Stripe webhook handler error:', err);
    return res.status(500).json({ error: err.message });
  }

  res.json({ received: true });
});

// ── Deposit routes (public, no auth) ─────────────────────────────────────────
const jwt = require('jsonwebtoken');
const depositStripe = require('stripe')(
  process.env.TEST_MODE === 'true'
    ? process.env.STRIPE_TEST_SECRET_KEY
    : process.env.STRIPE_SECRET_KEY
);

app.get('/deposit/success', (req, res) => {
  res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deposit Confirmed</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>✅ You're all set!</h2><p>Your spot is secured! We look forward to seeing you.</p></div></body></html>`);
});

app.get('/deposit/cancel', (req, res) => {
  res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deposit Pending</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>No problem!</h2><p>Your link is still valid. Tap the link in your text message to submit your deposit.</p></div></body></html>`);
});

app.get('/deposit/:token', async (req, res) => {
  let payload;
  try {
    payload = jwt.verify(req.params.token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(400).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link Expired</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>Link Expired</h2><p>This link has expired. Please call us to arrange your deposit.</p></div></body></html>`);
  }

  try {
    const { data: booking } = await supabase.from('bookings').select('*').eq('id', payload.bookingId).single();
    if (!booking) return res.status(404).send('Booking not found.');
    const { data: business } = await supabase.from('businesses').select('*').eq('id', booking.business_id).single();
    if (!business) return res.status(404).send('Business not found.');

    let customerId = booking.stripe_customer_id;
    if (!customerId) {
      const customer = await depositStripe.customers.create({
        name: booking.customer_name,
        phone: booking.customer_phone,
        metadata: { booking_id: booking.id },
      });
      customerId = customer.id;
      await supabase.from('bookings').update({ stripe_customer_id: customerId }).eq('id', booking.id);
    }

    const checkoutSession = await depositStripe.checkout.sessions.create({
      mode: 'setup',
      customer: customerId,
      metadata: { booking_id: booking.id },
      success_url: require('./appUrl').customerUrl('/deposit/success'),
      cancel_url: require('./appUrl').customerUrl('/deposit/cancel'),
    });

    res.redirect(checkoutSession.url);
  } catch (err) {
    console.error('GET /deposit/:token error:', err.message);
    res.status(500).send('Something went wrong. Please try again or contact us.');
  }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
// ('trust proxy' is set near the top: express-session needs req.secure for Secure cookies)
app.use(session({
  // No fixed fallback: without INTEL_SESSION_SECRET a random one is used (sessions reset on restart)
  secret: process.env.INTEL_SESSION_SECRET || require('crypto').randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' },
}));
app.use(authRoutes);
app.use(bookingPageRoutes);
app.use(logoRoutes);
app.use(exportRoutes);
app.use(calendarRoutes);
app.use(dashboardRoutes);
app.use(intelRoutes);

// ── Dashboard SPA ─────────────────────────────────────────────────────────────
// Serve dashboard static files (JS, CSS) under /dashboard/
app.use('/dashboard', express.static(path.join(__dirname, '..', 'dashboard')));
// Catch-all: any /dashboard/* route serves the React app
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'dashboard', 'index.html'));
});
app.get('/dashboard/login', (req, res) => {
  res.redirect(require('./appUrl').loginUrl());
});

// Initialize Supabase client
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

// Health check
app.get('/', (req, res) => {
  res.json({ 
    status: 'BookingAgent API is running',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

// Webhook endpoint for Vapi calls
app.post('/webhook/booking', security.vapiWebhookAuth(), async (req, res) => {
  try {
    console.log('📞 Received booking webhook');
    console.log('Message type:', req.body?.message?.type);

    const message = req.body.message || req.body;
    const messageType = message.type;

    // ── Type A: Custom Tool Call ──────────────────────────────────────────────
    if (messageType === 'tool-calls') {
      const toolCalls = message.toolCallList || message.toolCalls || [];
      console.log('Tool calls received:', toolCalls.map(tc => tc.function?.name).join(', '));

      const phoneNumber = message.call?.customer?.number;
      const assistantId = message.call?.assistantId;
      const callId = message.call?.id;
      const parseArgs = tc => {
        const a = tc.function?.arguments;
        if (typeof a !== 'string') return a || {};
        try { return JSON.parse(a); } catch { return {}; }
      };

      const business = toolCalls.length ? await findBusiness(phoneNumber, assistantId) : null;
      if (!business) {
        console.log('⚠️  Business not found for phone:', phoneNumber);
        return res.status(200).json({
          results: toolCalls.map(tc => ({ toolCallId: tc.id, result: 'Error: business not found' }))
        });
      }
      console.log(`✅ Found business: ${business.name}`);

      // checkAvailability: answer every availability question from the live calendar
      const results = [];
      for (const tc of toolCalls.filter(t => t.function?.name === 'checkAvailability')) {
        const args = parseArgs(tc);
        let result;
        try {
          result = await handleCheckAvailability(business, args, { onAvailable: slot => rememberAvailable(callId, slot) });
        } catch (err) {
          console.error('❌ checkAvailability failed:', err.message);
          result = "I couldn't check the schedule just now. Tell the caller you'll book their preferred time and the shop will text to confirm, then call bookAppointment.";
        }
        console.log('📅 checkAvailability', JSON.stringify(args), '→', result);
        results.push({ toolCallId: tc.id, result });
      }

      // saveCallerDetails: remember the caller's name (and phone / note) for this call
      for (const tc of toolCalls.filter(t => t.function?.name === 'saveCallerDetails')) {
        const args = parseArgs(tc);
        await rememberCaller(callId, args);
        console.log('👤 saveCallerDetails', JSON.stringify(args));
        results.push({ toolCallId: tc.id, result: args.customerName ? `Saved: ${args.customerName}. Carry on with the booking.` : 'No name was given. Ask the caller for their name, then call saveCallerDetails again.' });
      }

      // lookupService: is a service offered, and its price and length (in words)
      for (const tc of toolCalls.filter(t => t.function?.name === 'lookupService')) {
        const args = parseArgs(tc);
        let result;
        try {
          result = await handleLookupService(business, args);
        } catch (err) {
          console.error('❌ lookupService failed:', err.message);
          result = "I couldn't look up the service menu just now. Tell the caller the shop will confirm the price and time by text, and carry on with the booking.";
        }
        console.log('💇 lookupService', JSON.stringify(args), '→', result);
        results.push({ toolCallId: tc.id, result });
      }

      const toolCall = toolCalls.find(tc => tc.function?.name === 'bookAppointment');
      if (!toolCall) {
        return res.status(200).json({ results });
      }

      const toolCallArgs = parseArgs(toolCall);
      const bookingData = extractFromToolCall(toolCallArgs);
      console.log('Extracted booking data:', bookingData);

      // The model sometimes calls bookAppointment with no (or some) arguments and then
      // repeats the empty call. Fill gaps from what this call already confirmed.
      const known = fillFromCall(bookingData, await confirmedSlot(callId), phoneNumber, await callerDetails(callId));

      // Never save an incomplete booking
      let incomplete = incompleteBookingMessage(bookingData, known);
      if (incomplete) {
        const attempts = await countFailedBooking(callId);
        const onlyNameMissing = !bookingData.name && !incompleteBookingMessage({ ...bookingData, name: 'x' });
        if (onlyNameMissing && attempts >= 3) {
          // Last resort: everything but the name is known and the model is stuck. Book it
          // so the caller isn't lost; the shop has their number.
          bookingData.name = 'Phone caller (name not given)';
          bookingData.specialRequests = [bookingData.specialRequests !== 'none' && bookingData.specialRequests, 'Name not captured on the call'].filter(Boolean).join(' · ');
          console.log('⚠️  bookAppointment kept arriving without a name; booking with a placeholder name');
          incomplete = null;
        } else {
          console.log(`🚫 bookAppointment called with missing fields (attempt ${attempts}), not saved:`, JSON.stringify(toolCallArgs));
          let reply = incomplete;
          if (attempts >= 5) {
            // Stuck: stop the loop so the call doesn't end in silence. The shop has the caller's number.
            reply = 'NOT BOOKED, and do NOT call bookAppointment again on this call. Tell the caller you have their details and the shop will call or text them shortly to confirm the appointment. Then ask if there is anything else, and say goodbye.';
            if (attempts === 5) {
              sendOwnerEmail(business, `Call needs a follow-up: ${business.name}`,
                `The AI receptionist could not complete a booking on a call.\n\nCaller: ${bookingData.name || 'unknown'}\nPhone: ${bookingData.customerPhone || phoneNumber || 'unknown'}\nService: ${bookingData.service || 'unknown'}\nDate: ${bookingData.date || 'unknown'}  Time: ${bookingData.time || 'unknown'}\nTeam member: ${bookingData.preferredBarber || 'any'}\nVapi call: ${callId || 'n/a'}\n\nPlease contact them to confirm.`, { toShop: true }).catch(() => {});
            }
          } else if (!bookingData.date || !bookingData.time || !bookingData.service) {
            // checkAvailability's arguments arrive reliably; a specific-time check is remembered for this call
            reply += ' If you cannot fill in the arguments, first call checkAvailability with the exact date, time (HH:MM), service and team member the caller chose, then call bookAppointment again.';
          }
          results.push({ toolCallId: toolCall.id, result: reply });
          return res.status(200).json({ results });
        }
      }

      // Same booking already saved on this call (the model repeated the tool call)
      if (callId) {
        const { data: dupes } = await supabase.from('bookings').select('id')
          .eq('vapi_call_id', callId)
          .eq('appointment_date', bookingData.date)
          .eq('appointment_time', `${String(bookingData.time).slice(0, 5)}:00`)
          .limit(1);
        if (dupes && dupes.length) {
          console.log('ℹ️  Duplicate bookAppointment on the same call, not saved again');
          results.push({ toolCallId: toolCall.id, result: bookedMessage(bookingData, business.timezone, { repeat: true }) });
          return res.status(200).json({ results });
        }
      }

      // Re-check right before saving so two callers can't take the same time
      const slot = await checkBeforeBooking(business, {
        date: bookingData.date, time: bookingData.time, service: bookingData.service, preferredBarber: bookingData.preferredBarber,
      });
      if (!slot.ok) {
        console.log('🚫 Booking refused, time not available:', bookingData.date, bookingData.time);
        results.push({ toolCallId: toolCall.id, result: slot.message });
        return res.status(200).json({ results });
      }
      if (slot.durationMinutes) bookingData.durationMinutes = slot.durationMinutes;
      if (slot.teamMember) bookingData.preferredBarber = slot.teamMember;

      const depositStatus = business.deposit_enabled ? 'pending' : 'none';
      const savedBooking = await saveBooking(business, bookingData, callId, depositStatus);

      // Send notifications (non-blocking)
      let smsSent = false;
      try {
        smsSent = (await sendCustomerSMS(business, savedBooking)) !== false;
        await sendOwnerEmail(business, savedBooking);
        await createCalendarEvent(business, savedBooking);
        await maybeScheduleReminder(business, savedBooking);
        await supabase
          .from('bookings')
          .update({ sms_sent: true, email_sent: true })
          .eq('id', savedBooking.id);
      } catch (notificationError) {
        console.error('⚠️  Notification error:', notificationError);
      }

      // Respond to Vapi with what was booked, so the AI confirms and wraps up instead of retrying
      results.push({ toolCallId: toolCall.id, result: bookedMessage(bookingData, business.timezone, { smsSent }) });
      return res.status(200).json({ results });
    }

    // ── Type B: End-of-Call Report (regex fallback) ───────────────────────────
    if (messageType === 'end-of-call-report') {
      const phoneNumber = message.phoneNumber?.number;
      const assistantId = message.assistant?.id;
      const callId = message.call?.id;

      const business = await findBusiness(phoneNumber, assistantId);
      if (!business) {
        console.log('⚠️  Business not found for phone:', phoneNumber);
        return res.status(200).json({ success: false, message: 'Business not found' });
      }

      console.log(`✅ Found business: ${business.name}`);

      // The bookAppointment tool is the source of truth. If it was used on this
      // call (booked, or refused because the time was taken), don't re-create a
      // booking from the transcript.
      if (JSON.stringify(message).includes('bookAppointment')) {
        console.log('ℹ️  End-of-call report: booking handled by the bookAppointment tool, skipping fallback');
        return res.status(200).json({ success: true, skipped: 'handled_by_tool' });
      }
      if (callId) {
        const { data: existing } = await supabase.from('bookings').select('id').eq('vapi_call_id', callId).limit(1);
        if (existing && existing.length) {
          return res.status(200).json({ success: true, skipped: 'already_saved' });
        }
      }

      const bookingData = extractBookingInfo(req.body);
      console.log('Extracted booking data:', bookingData);

      if (!bookingData.customerPhone || !bookingData.name || !bookingData.date || !bookingData.time) {
        console.log('⚠️  Incomplete booking data:', bookingData);
        return res.status(200).json({ success: false, message: 'Incomplete booking data' });
      }

      const depositStatus = business.deposit_enabled ? 'pending' : 'none';
      const savedBooking = await saveBooking(business, bookingData, callId, depositStatus);

      try {
        await sendCustomerSMS(business, savedBooking);
        await sendOwnerEmail(business, savedBooking);
        await createCalendarEvent(business, savedBooking);
        await maybeScheduleReminder(business, savedBooking);
        await supabase
          .from('bookings')
          .update({ sms_sent: true, email_sent: true })
          .eq('id', savedBooking.id);
      } catch (notificationError) {
        console.error('⚠️  Notification error:', notificationError);
      }

      return res.status(200).json({ success: true, bookingId: savedBooking.id });
    }

    // Unknown message type — acknowledge without processing
    return res.status(200).json({ received: true });

  } catch (error) {
    console.error('❌ Webhook error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Legacy /api/businesses routes removed — unauthenticated, unused by any frontend.
// Business CRUD is handled by authenticated endpoints in dashboardRoutes.js.


// The old unauthenticated links (/connect-calendar/:businessId, /auth/google?businessId=)
// were removed: anyone knowing a shop's id could attach their own Google Calendar and
// receive its bookings. Shops connect from the dashboard (Settings → Calendar).

// Google OAuth - callback
app.get('/auth/google/callback', async (req, res) => {
  const { code, state = '', error: oauthError } = req.query;

  // Dashboard "Connect Google Calendar" button: state is 'cal.' + signed JWT
  if (String(state).startsWith('cal.')) {
    const back = status => res.redirect(303, `${require('./appUrl').dashboardUrl({ calendar: status })}#/settings/calendar`);
    let payload;
    try {
      payload = require('jsonwebtoken').verify(String(state).slice(4), process.env.JWT_SECRET);
      if (payload.purpose !== 'calendar-connect' || !payload.businessId) throw new Error('wrong purpose');
    } catch (err) {
      console.warn('⚠️  Calendar connect: bad or expired state:', err.message);
      return back('expired');
    }
    if (oauthError || !code) return back('cancelled');
    try {
      const tokens = await getTokensFromCode(code);
      if (!tokens.refresh_token) {
        console.warn('⚠️  Calendar connect: Google returned no refresh token for', payload.businessId);
        return back('failed');
      }
      const email = await getPrimaryCalendarEmail(tokens);
      const updates = {
        google_access_token: tokens.access_token,
        google_refresh_token: tokens.refresh_token,
        google_token_expiry: tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : null,
      };
      let { error } = await supabase.from('businesses').update({ ...updates, google_calendar_email: email }).eq('id', payload.businessId);
      if (error && /google_calendar_email/.test(error.message || '')) {
        // Column not migrated yet — save the connection without the email
        ({ error } = await supabase.from('businesses').update(updates).eq('id', payload.businessId));
      }
      if (error) throw error;
      console.log('✅ Google Calendar connected from dashboard for business:', payload.businessId);
      return back('connected');
    } catch (err) {
      console.error('❌ Calendar connect failed:', err.message);
      return back('failed');
    }
  }

  // Anything else (e.g. the removed legacy link) is refused: the state must be signed
  console.warn('⚠️  Google callback with an unsigned state refused');
  res.status(400).send('This link is no longer valid. Connect Google Calendar from your dashboard: Settings → Calendar.');
});



// ── Signup routes ──────────────────────────────────────────────────────────

// GET /signup — the signup form lives on the website; send people there.
// (The old form here didn't collect a password, so it can't create usable accounts.)
app.get('/signup', (req, res) => {
  const plan = ['solo', 'starter', 'pro'].includes(req.query.plan) ? `?plan=${req.query.plan}` : '';
  res.redirect(302, `https://bimblyai.com/signup${plan}`);
});

// POST /signup — create business and return Stripe checkout URL
app.post('/signup', async (req, res) => {
  const { errors, values } = validateSignup(req.body || {});
  const { businessName, ownerName, email, password, phone, businessType, city, province, plan } = values;

  // Never log the password
  console.log('📝 Signup attempt:', { businessName, ownerName, email, phone, businessType, city, province, plan });

  const failed = Object.keys(errors);
  if (failed.length) {
    console.log('  ↳ rejected, invalid fields:', failed.join(', '));
    return res.status(400).json({ error: errors[failed[0]], fields: errors });
  }

  let business;
  try {
    const passwordHash = await bcrypt.hash(password, 10);
    business = await createBusiness({ businessName, ownerName, email, phone, businessType, plan, city, province, passwordHash });
  } catch (err) {
    if (err.isUserFacing) {
      return res.status(409).json({ error: err.message });
    }
    console.error('❌ createBusiness failed');
    console.error('  message:', err.message);
    console.error('  code:', err.code);
    console.error('  details:', err.details);
    console.error('  hint:', err.hint);
    console.error('  stack:', err.stack);
    return res.status(500).json({ error: 'Failed to create account. Please try again.' });
  }

  try {
    const session = await createCheckoutSession(business.id, email, business.plan);
    res.json({ checkoutUrl: session.url });
  } catch (err) {
    console.error('❌ createCheckoutSession failed for business:', business.id);
    console.error('  message:', err.message);
    console.error('  type:', err.type);
    console.error('  stack:', err.stack);
    return res.status(500).json({ error: err.message || 'Failed to create checkout session. Please try again.' });
  }
});

// ── Billing routes ─────────────────────────────────────────────────────────

// GET /billing/checkout?businessId=xxx&plan=solo|starter|pro
// Creates a Stripe Checkout Session and redirects to Stripe hosted page
app.get('/billing/checkout', async (req, res) => {
  const { businessId, plan } = req.query;
  if (!businessId) return res.status(400).send('Missing businessId');

  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, email, billing_email, plan, stripe_subscription_id')
      .eq('id', businessId)
      .single();

    if (error || !business) return res.status(404).send('Business not found');

    // A shop that already subscribed must change plans from the dashboard
    // (POST /api/billing/change-plan). A second checkout would start a second
    // subscription and re-run provisioning (new phone number, new assistant).
    if (business.stripe_subscription_id) {
      return res.redirect(303, '/dashboard/#/billing');
    }

    // Use plan from query param (upgrade flow), fall back to business's current plan
    const checkoutPlan = plan || business.plan || 'solo';
    const session = await createCheckoutSession(
      businessId,
      business.billing_email || business.email,
      checkoutPlan
    );
    res.redirect(303, session.url);
  } catch (err) {
    console.error('❌ Checkout error:', err);
    res.status(500).send('Failed to create checkout session');
  }
});

// GET /billing/success
app.get('/billing/success', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>You're all set — Bimbly</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f9fafb;}
.box{text-align:center;max-width:480px;padding:2rem;}
h1{font-size:1.8rem;color:#1f2937;margin-bottom:1rem;}
p{color:#6b7280;line-height:1.6;}</style></head>
<body><div class="box">
<div style="font-size:3rem;">✅</div>
<h1>You're all set!</h1>
<p>Bimbly Receptionist is now active. You'll receive a confirmation email shortly.</p>
<p style="margin-top:1.5rem;"><a href="https://bimblyai.com" style="color:#D85A30;">← Back to bimblyai.com</a></p>
</div></body></html>`);
});

// GET /billing/cancel
app.get('/billing/cancel', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>No worries — Bimbly</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f9fafb;}
.box{text-align:center;max-width:480px;padding:2rem;}
h1{font-size:1.8rem;color:#1f2937;margin-bottom:1rem;}
p{color:#6b7280;line-height:1.6;}</style></head>
<body><div class="box">
<div style="font-size:3rem;">👋</div>
<h1>No worries.</h1>
<p>You can start your free trial anytime at <a href="https://bimblyai.com" style="color:#D85A30;">bimblyai.com</a></p>
</div></body></html>`);
});


// ── POST /onboarding/complete ────────────────────────────────────────────────
// Called by the dashboard after the onboarding wizard finishes.
// Updates the Vapi assistant with the finalised services and barbers.
const authMiddlewareFn = require('./authMiddleware');
app.post('/onboarding/complete', authMiddlewareFn, async (req, res) => {
  try {
    const businessId = req.business.id;
    const { services, barbers, timezone, supported_languages } = req.body;

    const { data: business } = await supabase
      .from('businesses')
      .select('id, name, vapi_assistant_id, supported_languages, timezone')
      .eq('id', businessId)
      .single();

    if (!business) return res.status(404).json({ error: 'Business not found' });

    if (business.vapi_assistant_id) {
      const merged = { ...business, timezone: timezone || business.timezone, supported_languages: supported_languages || business.supported_languages };
      await updateVapiAssistant(business.vapi_assistant_id, merged, services || [], barbers || []);
      console.log(`✅ Onboarding complete for ${business.name} — Vapi assistant updated`);
    } else {
      console.warn(`⚠️  Onboarding complete for ${business.name} — no Vapi assistant ID on record, skipping update`);
    }

    res.json({ success: true });
  } catch (err) {
    console.error('POST /onboarding/complete error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Walk-in Queue (public) ────────────────────────────────────────────────────
// GET /q/:businessId — mobile form for customers to join the queue
app.get('/q/:businessId', async (req, res) => {
  const { data: business, error } = await supabase
    .from('businesses')
    .select('name, queue_enabled')
    .eq('id', req.params.businessId)
    .single();

  if (error || !business) return res.status(404).send('Business not found.');
  if (!business.queue_enabled) {
    return res.status(403).send('Walk-in queue is not enabled for this business.');
  }

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Join Queue — ${security.escapeHtml(business.name)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
    .card { background: #fff; border-radius: 12px; padding: 32px 24px; max-width: 420px; width: 100%; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    h1 { font-size: 22px; color: #111827; margin-bottom: 6px; }
    .sub { font-size: 14px; color: #6b7280; margin-bottom: 24px; }
    label { display: block; font-size: 13px; font-weight: 600; color: #374151; margin-bottom: 4px; margin-top: 14px; }
    input, select { width: 100%; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 15px; color: #111827; background: #fff; }
    button { margin-top: 20px; width: 100%; padding: 13px; background: #534AB7; color: #fff; font-size: 16px; font-weight: 700; border: none; border-radius: 8px; cursor: pointer; }
    button:active { background: #4338ca; }
    .success { text-align: center; padding: 24px 0; }
    .success h2 { font-size: 24px; color: #10b981; margin-bottom: 8px; }
    .success p { color: #374151; font-size: 15px; }
  </style>
</head>
<body>
  <div class="card" id="formCard">
    <h1>Join the Queue</h1>
    <p class="sub">${security.escapeHtml(business.name)} — walk-in waitlist</p>
    <form id="joinForm">
      <label>Your Name *</label>
      <input type="text" id="name" placeholder="e.g. Alex" required>
      <label>Phone Number *</label>
      <input type="tel" id="phone" placeholder="+1 (416) 555-0000" required>
      <label>Service (optional)</label>
      <input type="text" id="service" placeholder="e.g. Haircut">
      <label>Team Member Preference (optional)</label>
      <input type="text" id="barber" placeholder="e.g. Sam, or leave blank">
      <button type="submit" id="submitBtn">Join Queue</button>
    </form>
  </div>
  <script>
    document.getElementById('joinForm').addEventListener('submit', async function(e) {
      e.preventDefault();
      const btn = document.getElementById('submitBtn');
      btn.disabled = true; btn.textContent = 'Joining...';
      try {
        const res = await fetch(${security.jsonForScript('/q/' + req.params.businessId)}, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerName: document.getElementById('name').value.trim(),
            customerPhone: document.getElementById('phone').value.trim(),
            service: document.getElementById('service').value.trim() || null,
            preferredBarber: document.getElementById('barber').value.trim() || null,
          }),
        });
        const data = await res.json();
        if (!res.ok) { alert(data.error || 'Something went wrong.'); btn.disabled = false; btn.textContent = 'Join Queue'; return; }
        document.getElementById('formCard').innerHTML = '<div class="success"><h2>You\\'re in!</h2><p>You are #' + data.position + ' in the queue.<br>We\\'ll text you when it\\'s your turn.</p></div>';
      } catch { alert('Network error. Please try again.'); btn.disabled = false; btn.textContent = 'Join Queue'; }
    });
  </script>
</body>
</html>`);
});

// POST /q/:businessId — submit walk-in queue entry
app.post('/q/:businessId', async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('queue_enabled')
      .eq('id', req.params.businessId)
      .single();
    if (error || !business) return res.status(404).json({ error: 'Business not found.' });
    if (!business.queue_enabled) return res.status(403).json({ error: 'Queue is not enabled.' });

    const { customerName, customerPhone, service, preferredBarber } = req.body;
    if (!customerName || !customerPhone) {
      return res.status(400).json({ error: 'Name and phone are required.' });
    }
    const result = await queueService.joinQueue(req.params.businessId, {
      customerName, customerPhone, service, preferredBarber,
    });
    res.json({ position: result.position, entry: result.entry });
  } catch (err) {
    console.error('POST /q/:businessId error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /health ──────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    testMode: process.env.TEST_MODE === 'true',
    services: {
      supabase:  process.env.SUPABASE_URL        ? 'connected'   : 'missing',
      stripe:    (process.env.TEST_MODE === 'true' ? process.env.STRIPE_TEST_SECRET_KEY : process.env.STRIPE_SECRET_KEY)
                                                 ? (process.env.TEST_MODE === 'true' ? 'test' : 'live') : 'missing',
      twilio:    process.env.TWILIO_ACCOUNT_SID  ? 'configured'  : 'missing',
      vapi:      process.env.VAPI_API_KEY         ? 'configured'  : 'missing',
      sendgrid:  process.env.SENDGRID_API_KEY     ? 'configured'  : 'missing',
    },
  });
});




// ── POST /admin/generate-research-report ──────────────────────────────────────
// Triggers a one-time deep competitor research report (3-5 min, async).
// Immediately returns 202; report emails to vaghefi@gmail.com when done.
app.post('/admin/generate-research-report', async (req, res) => {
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
app.get('/admin/vapi-assistants', async (req, res) => {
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
app.delete('/admin/vapi-assistants/:id', async (req, res) => {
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

// ── POST /admin/clone-vapi-for-sams ───────────────────────────────────────────
// One-shot: creates a proper cloned Vapi assistant for Sam's Barbershop and
// updates the businesses table with the new assistant ID.
app.post('/admin/clone-vapi-for-sams', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const { createVapiAssistant } = require('./vapiService');
    const { createClient } = require('@supabase/supabase-js');
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

    const BUSINESS_ID = 'a09fdd0b-421e-479a-b4d7-120f6a72a043';

    // Fetch business + services from Supabase
    const { data: biz, error: bizErr } = await supabase
      .from('businesses')
      .select('id, name, address, timezone, supported_languages, business_hours, barbers')
      .eq('id', BUSINESS_ID)
      .single();
    if (bizErr) throw new Error('Supabase business fetch failed: ' + bizErr.message);

    const { data: svcRows, error: svcErr } = await supabase
      .from('services')
      .select('name, price, duration_minutes, description')
      .eq('business_id', BUSINESS_ID)
      .eq('is_active', true);
    if (svcErr) throw new Error('Supabase services fetch failed: ' + svcErr.message);

    const business = {
      ...biz,
      supported_languages: biz.supported_languages || ['en', 'ko'],
    };

    const assistantId = await createVapiAssistant(business, {
      services: svcRows || [],
      businessHours: biz.business_hours || null,
    });

    // Update businesses table
    const { error } = await supabase
      .from('businesses')
      .update({ vapi_assistant_id: assistantId })
      .eq('id', BUSINESS_ID);

    if (error) throw new Error('Supabase update failed: ' + error.message);

    return res.json({ ok: true, assistantId });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /admin/patch-sams-prompt ────────────────────────────────────────────
// Rebuilds Sam's Barbershop Vapi system prompt from vapi-system-prompt.txt
// using real business data (hours, services) and PATCHes the live assistant.
app.post('/admin/patch-sams-prompt', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (!process.env.ADMIN_SECRET || adminKey !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const { buildSystemPrompt } = require('./vapiService');
    const { createClient } = require('@supabase/supabase-js');
    const axios = require('axios');
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

    const BUSINESS_ID = 'a09fdd0b-421e-479a-b4d7-120f6a72a043';

    const { data: biz, error: bizErr } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', BUSINESS_ID)
      .single();
    if (bizErr) throw new Error('Supabase business: ' + bizErr.message);

    const { data: services, error: svcErr } = await supabase
      .from('services')
      .select('*')
      .eq('business_id', BUSINESS_ID);
    if (svcErr) throw new Error('Supabase services: ' + svcErr.message);

    const assistantId = biz.vapi_assistant_id;
    if (!assistantId) throw new Error('No vapi_assistant_id on businesses row');

    const systemPrompt = buildSystemPrompt(biz, {
      services: services || [],
      businessHours: biz.business_hours || null,
    });

    // Fetch current assistant to preserve model config
    const getRes = await axios.get(
      `https://api.vapi.ai/assistant/${assistantId}`,
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );
    const current = getRes.data;
    const messages = (current.model && current.model.messages) || [];
    const sysMsgIndex = messages.findIndex(m => m.role === 'system');
    const updatedMessages = [...messages];
    if (sysMsgIndex >= 0) {
      updatedMessages[sysMsgIndex] = { ...messages[sysMsgIndex], content: systemPrompt };
    } else {
      updatedMessages.push({ role: 'system', content: systemPrompt });
    }

    // Build the PATCH payload — system prompt + clear firstMessage to remove any hardcoded AI name
    const patchPayload = {
      model: { ...current.model, messages: updatedMessages },
      // Reset firstMessage to a generic greeting so no AI name is introduced
      firstMessage: `Hello! Thank you for calling ${biz.name}. How can I help you today?`,
    };

    await axios.patch(
      `https://api.vapi.ai/assistant/${assistantId}`,
      patchPayload,
      { headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );

    res.json({
      ok: true,
      assistantId,
      promptSnippet: systemPrompt.substring(0, 300),
      firstMessage: patchPayload.firstMessage,
    });
  } catch (err) {
    console.error('/admin/patch-sams-prompt error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /admin/release-twilio-numbers ─────────────────────────────────────────
// Verifies numbers are not in the businesses table, then releases them from Twilio.
app.post('/admin/release-twilio-numbers', async (req, res) => {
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
app.post('/admin/patch-vapi-voice', async (req, res) => {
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
app.post('/admin/patch-vapi-transcriber', async (req, res) => {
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
app.post('/admin/patch-vapi-template', async (req, res) => {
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
app.get('/admin/vapi-template', async (req, res) => {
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
app.post('/admin/resend-welcome', express.json(), async (req, res) => {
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
const { deleteVapiAssistant } = require('./vapiService');
app.post('/admin/test-provisioning', express.json(), async (req, res) => {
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

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  setInterval(() => queueService.autoExpireNoShows(), 60_000);
  setInterval(() => sendDueReminders(), 3_600_000); // every hour
  console.log(`🚀 BookingAgent server running on port ${PORT}`);
  console.log(`📊 Environment: ${process.env.NODE_ENV}`);
  console.log(`🔗 Health check: http://localhost:${PORT}`);
  if (process.env.TEST_MODE === 'true') {
    console.warn('⚠️  TEST MODE ACTIVE — using Stripe sandbox credentials');
    console.warn('⚠️  TEST MODE: Twilio/Vapi still use live credentials — test resources will be auto-released if cleanup=true');
  }
  console.log('Supabase URL configured:', process.env.SUPABASE_URL ? process.env.SUPABASE_URL.substring(0, 30) + '...' : 'MISSING');
  console.log('Node version:', process.version);
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.warn('⚠️  STRIPE_WEBHOOK_SECRET is not set — webhook signature verification disabled. Set this after configuring the webhook in the Stripe dashboard.');
  }
  if (!process.env.JWT_SECRET) {
    console.warn('⚠️  JWT_SECRET is not set — dashboard authentication will fail. Set this in Render environment variables.');
  }
  if (!process.env.STRIPE_SOLO_PRICE_ID) {
    console.warn('⚠️  STRIPE_SOLO_PRICE_ID is not set — Solo plan signups will fail.');
  }
  if (!process.env.STRIPE_STARTER_PRICE_ID) {
    console.warn('⚠️  STRIPE_STARTER_PRICE_ID is not set — Starter plan signups will fail.');
  }
  if (!process.env.STRIPE_PRO_PRICE_ID) {
    console.warn('⚠️  STRIPE_PRO_PRICE_ID is not set — Pro plan signups will fail.');
  }
  if (!process.env.VAPI_API_KEY) {
    console.warn('⚠️  VAPI_API_KEY is not set — Vapi assistant provisioning will fail.');
  }
  if (!process.env.ADMIN_SECRET) {
    console.warn('⚠️  ADMIN_SECRET not set — /admin/* endpoints will return 403');
    // Add ADMIN_SECRET to Render env vars: any long random string (e.g. openssl rand -hex 32)
  }
  if (!process.env.INTEL_USERNAME || !process.env.INTEL_PASSWORD) {
    console.warn('⚠️  INTEL_USERNAME / INTEL_PASSWORD not set — /intel portal will not be accessible.');
  }
  if (!process.env.INTEL_SESSION_SECRET) {
    console.warn('⚠️  INTEL_SESSION_SECRET not set — using insecure fallback. Set this in Render env vars.');
  }
  console.log('\nAdd these to Render env vars for the bookingagent service:');
  console.log('  INTEL_USERNAME=your_chosen_username');
  console.log('  INTEL_PASSWORD=your_chosen_password');
  console.log('  INTEL_SESSION_SECRET=any_long_random_string');
});