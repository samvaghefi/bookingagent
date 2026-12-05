'use strict';

// Stripe: subscription checkout + provisioning (checkout.session.completed),
// the billing webhook, the Stripe Connect webhook (shops' own accounts), and the
// /billing/checkout|success|cancel pages. Mounted BEFORE express.json(): both
// webhooks need the raw body to check Stripe's signature.

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const { sendOwnerEmail, sendWelcomeEmail, sendInternalSignupNotification, sendPaymentFailedEmail } = require('./notificationService');
const stripe = require('stripe')(
  process.env.TEST_MODE === 'true'
    ? process.env.STRIPE_TEST_SECRET_KEY
    : process.env.STRIPE_SECRET_KEY
);
const { createCheckoutSession, planForPriceId } = require('./billingService');
const payments = require('./paymentsService');
const { provisionPhoneNumber, releasePhoneNumber } = require('./twilioProvisioningService');
const { createVapiAssistant, attachPhoneNumber } = require('./vapiService');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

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
router.post('/billing/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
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
      // Deposits and booking payments happen on the shops' own Stripe accounts and
      // arrive at /billing/connect-webhook; anything with a booking_id here is ignored
      if (!session.metadata?.booking_id) await handleCheckoutCompleted(session);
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

// ── Stripe Connect webhook: events from the shops' own Stripe accounts ───────
// (Stripe Dashboard → Webhooks → endpoint "Events on connected accounts".)
router.post('/billing/connect-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    event = payments.constructConnectEvent(req.body, req.headers['stripe-signature']);
  } catch (err) {
    console.error('❌ Stripe Connect webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  try {
    const result = await payments.handleConnectEvent(event, {
      onPaid: (business, booking) => require('./bookingPageRoutes').notifyBooking(business, booking),
      onPayLater: (business, booking) => require('./bookingPageRoutes').notifyBooking(business, booking,
        { depositLink: payments.depositsActive(business) }),
    });
    console.log(`🔔 Stripe Connect ${event.type} (${event.account}): ${result}`);
  } catch (err) {
    console.error('❌ Stripe Connect webhook handler error:', err.message);
    return res.status(500).json({ error: err.message });
  }
  res.json({ received: true });
});

// ── Billing routes ─────────────────────────────────────────────────────────

// GET /billing/checkout?businessId=xxx&plan=solo|starter|pro
// Creates a Stripe Checkout Session and redirects to Stripe hosted page
router.get('/billing/checkout', async (req, res) => {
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
router.get('/billing/success', (req, res) => {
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
router.get('/billing/cancel', (req, res) => {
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

module.exports = router;
