'use strict';

/**
 * Online payments and no-show deposits through Stripe Connect.
 *
 * Each shop has its own Stripe account (connected account) with the full Stripe
 * Dashboard. Stripe bills the shop for its fees and is responsible for fraud and
 * chargeback losses (controller: fees.payer 'account', losses.payments 'stripe').
 * Every charge is a DIRECT charge on that account: the shop is the merchant,
 * Stripe takes its fee from the payment (and keeps it on refunds) and pays the
 * rest to the shop's bank. Bimbly never holds the money and takes no fee.
 *
 * Only shops with businesses.payments_mode set can use this:
 *   'test' → Stripe sandbox keys (STRIPE_TEST_SECRET_KEY), 'live' → live keys.
 * TEST_MODE=true forces sandbox keys for every shop (local development).
 */

const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');
const jwt = require('jsonwebtoken');
const { customerUrl, dashboardUrl } = require('./appUrl');
const { taxLines, rateLabel } = require('./salesTax');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const clients = {};
function stripeClient(mode) {
  const key = mode === 'test' ? process.env.STRIPE_TEST_SECRET_KEY : process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error(`Stripe ${mode} key is not set.`);
  if (!clients[mode]) clients[mode] = Stripe(key);
  return clients[mode];
}

function modeFor(business) {
  if (process.env.TEST_MODE === 'true') return 'test';
  return business && business.payments_mode === 'test' ? 'test' : 'live';
}

function stripeFor(business) {
  return stripeClient(modeFor(business));
}

// The shop can use Stripe payments at all (the Payments settings tab shows)
function paymentsAvailable(business) {
  return !!business && (business.payments_mode === 'test' || business.payments_mode === 'live');
}

// The shop's Stripe account is set up and can take payments
function connectReady(business) {
  return paymentsAvailable(business)
    && !!business.stripe_connect_account_id
    && business.stripe_connect_status === 'active';
}

// No-show deposits only work through the shop's own Stripe account
function depositsActive(business) {
  return !!business && !!business.deposit_enabled && connectReady(business) && business.deposit_amount > 0;
}

// What the booking page offers: 'off' | 'optional' | 'required'
function onlinePaymentMode(business) {
  if (!connectReady(business)) return 'off';
  return ['optional', 'required'].includes(business.online_payment) ? business.online_payment : 'off';
}

const opts = business => ({ stripeAccount: business.stripe_connect_account_id });

// ── Connect onboarding ───────────────────────────────────────────────────────

function statusFromAccount(account) {
  if (account.charges_enabled && account.payouts_enabled) return 'active';
  if (account.details_submitted) return 'review';
  return 'pending';
}

async function saveStatus(businessId, fields) {
  await supabase.from('businesses').update(fields).eq('id', businessId);
}

// Returns a Stripe-hosted onboarding link (creates the account on first use)
async function onboardingLink(business) {
  if (!paymentsAvailable(business)) throw Object.assign(new Error('Online payments are not available for this shop yet.'), { status: 403 });
  const stripe = stripeFor(business);
  let accountId = business.stripe_connect_account_id;
  if (!accountId) {
    const account = await stripe.accounts.create({
      controller: {
        stripe_dashboard: { type: 'full' },
        fees: { payer: 'account' },
        losses: { payments: 'stripe' },
      },
      country: 'CA',
      email: business.email || undefined,
      business_profile: { name: business.name || undefined, mcc: '7230' }, // 7230 = barber and beauty shops
      // Stripe requires transfers alongside card_payments (checked against the sandbox 2026-11-30)
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { business_id: business.id },
    });
    accountId = account.id;
    await saveStatus(business.id, { stripe_connect_account_id: accountId, stripe_connect_status: 'pending' });
  }
  const link = await stripe.accountLinks.create({
    account: accountId,
    type: 'account_onboarding',
    refresh_url: `${dashboardUrl({ stripe: 'refresh' })}#/settings/payments`,
    return_url: `${dashboardUrl({ stripe: 'return' })}#/settings/payments`,
  });
  return link.url;
}

// Reads the account from Stripe and saves its status
async function refreshStatus(business) {
  if (!paymentsAvailable(business) || !business.stripe_connect_account_id) {
    return { status: null, requirements: [] };
  }
  const account = await stripeFor(business).accounts.retrieve(business.stripe_connect_account_id);
  const status = statusFromAccount(account);
  if (status !== business.stripe_connect_status) await saveStatus(business.id, { stripe_connect_status: status });
  return { status, requirements: (account.requirements && account.requirements.currently_due) || [] };
}

// Shops sign in to their own Stripe Dashboard with the login they made during setup
async function stripeDashboardLink(business) {
  if (!business.stripe_connect_account_id) throw Object.assign(new Error('Stripe is not set up yet.'), { status: 400 });
  return modeFor(business) === 'test' ? 'https://dashboard.stripe.com/test/dashboard' : 'https://dashboard.stripe.com/';
}

// ── Booking payments ─────────────────────────────────────────────────────────

// Price of the chosen services from the shop's own menu (never trusts the browser),
// plus sales tax for the shop's province. Returns null when any service has no
// price, so it can't be paid online.
async function priceServices(business, serviceNames) {
  const { data } = await supabase.from('services')
    .select('name, price').eq('business_id', business.id).eq('is_active', true);
  const byName = new Map((data || []).map(s => [String(s.name).trim().toLowerCase(), s]));
  const items = [];
  for (const raw of serviceNames) {
    const svc = byName.get(String(raw).trim().toLowerCase());
    const cents = svc ? Math.round(Number(svc.price) * 100) : NaN;
    if (!svc || !(cents > 0)) return null;
    items.push({ name: svc.name, cents });
  }
  if (!items.length) return null;
  const subtotal = items.reduce((s, i) => s + i.cents, 0);
  const taxes = taxLines(business, subtotal);
  const tax = taxes.reduce((s, t) => s + t.cents, 0);
  return { items, subtotal, taxes, tax, total: subtotal + tax };
}

function payToken(bookingId) {
  return jwt.sign({ bookingId, purpose: 'pay' }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

function readPayToken(token) {
  const p = jwt.verify(token, process.env.JWT_SECRET);
  if (p.purpose !== 'pay') throw new Error('wrong token');
  return p.bookingId;
}

const PAY_WINDOW_MIN = 30; // Stripe's minimum Checkout expiry

// Starts Stripe Checkout for a booking; returns the Stripe page URL
async function createBookingCheckout(business, booking, priced) {
  const stripe = stripeFor(business);
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [
      ...priced.items.map(i => ({
        quantity: 1,
        price_data: { currency: 'cad', unit_amount: i.cents, product_data: { name: i.name } },
      })),
      ...(priced.taxes || []).filter(t => t.cents > 0).map(t => ({
        quantity: 1,
        price_data: { currency: 'cad', unit_amount: t.cents, product_data: { name: rateLabel(t) } },
      })),
    ],
    customer_email: booking.customer_email || undefined,
    payment_intent_data: {
      // Stripe always emails a receipt for live payments when receipt_email is set
      // (whatever the shop's own email settings). Sandbox payments never get one.
      receipt_email: booking.customer_email || undefined,
      description: `${business.name}: ${booking.appointment_date} ${String(booking.appointment_time).slice(0, 5)}`,
      metadata: { booking_id: booking.id, business_id: business.id },
    },
    metadata: { kind: 'booking_payment', booking_id: booking.id, business_id: business.id },
    expires_at: Math.floor(Date.now() / 1000) + PAY_WINDOW_MIN * 60 + 60,
    success_url: customerUrl(`/pay/done?t=${payToken(booking.id)}`),
    cancel_url: customerUrl(`/pay/${payToken(booking.id)}?cancelled=1`),
  }, opts(business));
  await supabase.from('bookings').update({
    stripe_checkout_session_id: session.id,
    stripe_account_id: business.stripe_connect_account_id,
    payment_amount: priced.total,
    tax_amount: priced.tax || 0,
  }).eq('id', booking.id);
  return session.url;
}

async function refundBooking(business, booking) {
  if (booking.payment_status !== 'paid' || !booking.stripe_payment_intent_id) {
    throw Object.assign(new Error('This booking has no online payment to refund.'), { status: 400 });
  }
  await stripeFor(business).refunds.create(
    { payment_intent: booking.stripe_payment_intent_id },
    { stripeAccount: booking.stripe_account_id || business.stripe_connect_account_id },
  );
  await supabase.from('bookings').update({ payment_status: 'refunded' }).eq('id', booking.id);
}

// ── No-show deposits (card saved on the shop's account, charged only on a no-show) ──

function depositText(business) {
  const amt = `CA$${(business.deposit_amount / 100).toFixed(2).replace(/\.00$/, '')}`;
  return `${business.name} keeps this card on file for a ${amt} no-show fee. You won't be charged unless you miss your appointment.`;
}

/**
 * Stripe page that saves the customer's card for the no-show deposit (nothing is charged).
 * hold: an online booking waiting for this card. Its texts are sent once the card is
 * saved, and it is cancelled (time released) if the page expires first. Deposit links
 * sent by text after a confirmed booking (phone calls) never cancel anything.
 */
async function createDepositCheckout(business, booking, { hold = false } = {}) {
  const stripe = stripeFor(business);
  const o = opts(business);
  let customerId = booking.stripe_account_id === business.stripe_connect_account_id ? booking.stripe_customer_id : null;
  if (!customerId) {
    const customer = await stripe.customers.create({
      name: booking.customer_name,
      phone: booking.customer_phone,
      email: booking.customer_email || undefined,
      metadata: { booking_id: booking.id },
    }, o);
    customerId = customer.id;
    await supabase.from('bookings').update({
      stripe_customer_id: customerId,
      stripe_account_id: business.stripe_connect_account_id,
    }).eq('id', booking.id);
  }
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    currency: 'cad',
    payment_method_types: ['card'],
    customer: customerId,
    metadata: { kind: 'deposit', booking_id: booking.id, business_id: business.id, ...(hold ? { hold: '1' } : {}) },
    custom_text: { submit: { message: depositText(business) } },
    expires_at: Math.floor(Date.now() / 1000) + PAY_WINDOW_MIN * 60 + 60,
    success_url: customerUrl(`/deposit/done?t=${payToken(booking.id)}`),
    cancel_url: customerUrl(`/deposit/back?t=${payToken(booking.id)}`),
  }, o);
  await supabase.from('bookings').update({ stripe_checkout_session_id: session.id }).eq('id', booking.id);
  return session.url;
}

async function chargeNoShow(business, booking) {
  const intent = await stripeFor(business).paymentIntents.create({
    amount: business.deposit_amount,
    currency: 'cad',
    customer: booking.stripe_customer_id,
    payment_method: booking.stripe_payment_method_id,
    payment_method_types: ['card'],
    confirm: true,
    off_session: true,
    description: `No-show deposit: ${business.name}, ${booking.appointment_date}`,
    metadata: { booking_id: booking.id, business_id: business.id, kind: 'no_show_deposit' },
  }, { stripeAccount: booking.stripe_account_id || business.stripe_connect_account_id });
  await supabase.from('bookings')
    .update({ deposit_status: 'charged', deposit_payment_intent_id: intent.id })
    .eq('id', booking.id);
}

// ── Connect webhook (events from the shops' accounts) ────────────────────────

// Verifies against every Connect webhook secret we have (sandbox + live)
function constructConnectEvent(rawBody, signature) {
  const secrets = [process.env.STRIPE_CONNECT_WEBHOOK_SECRET, process.env.STRIPE_TEST_CONNECT_WEBHOOK_SECRET].filter(Boolean);
  if (!secrets.length) throw new Error('No Connect webhook secret is set.');
  let lastErr;
  for (const secret of secrets) {
    try { return Stripe.webhooks.constructEvent(rawBody, signature, secret); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function loadBooking(id) {
  const { data } = await supabase.from('bookings').select('*').eq('id', id).maybeSingle();
  return data;
}

async function loadBusinessByAccount(accountId) {
  const { data } = await supabase.from('businesses').select('*').eq('stripe_connect_account_id', accountId).maybeSingle();
  return data;
}

/**
 * Handles one Connect event. `hooks.onPaid(business, booking)` runs after a
 * required online payment succeeds (sends the confirmation text, calendar, ...).
 */
async function handleConnectEvent(event, hooks = {}) {
  const obj = event.data.object;
  const business = event.account ? await loadBusinessByAccount(event.account) : null;
  if (!business) return 'ignored: unknown account';

  if (event.type === 'account.updated') {
    // Stripe doesn't send events in order, so read the account as it is now
    // (an older "payouts not ready yet" event arriving last must not win)
    const account = await stripeFor(business).accounts.retrieve(event.account);
    await saveStatus(business.id, { stripe_connect_status: statusFromAccount(account) });
    return 'account updated';
  }

  const kind = obj.metadata && obj.metadata.kind;
  const bookingId = obj.metadata && obj.metadata.booking_id;
  if (!bookingId) return 'ignored: no booking';
  const booking = await loadBooking(bookingId);
  if (!booking || booking.business_id !== business.id) return 'ignored: booking not found';

  if (event.type === 'checkout.session.completed' && kind === 'deposit') {
    if (booking.deposit_status === 'secured') return 'ignored';
    const setupIntent = await stripeFor(business).setupIntents.retrieve(obj.setup_intent, opts(business));
    // Only the first of webhook / return-page sync wins, so the texts go out once
    const { data: won } = await supabase.from('bookings').update({
      deposit_status: 'secured',
      stripe_customer_id: obj.customer,
      stripe_payment_method_id: setupIntent.payment_method,
      stripe_setup_intent_id: obj.setup_intent,
      stripe_account_id: event.account,
    }).eq('id', booking.id).neq('deposit_status', 'secured').select('id');
    if (!won || !won.length) return 'ignored';
    // An online booking waiting for this card is confirmed now (texts, calendar)
    if (obj.metadata.hold === '1' && booking.status !== 'cancelled' && hooks.onPaid) await hooks.onPaid(business, booking);
    return 'deposit secured';
  }

  if (event.type === 'checkout.session.expired' && kind === 'deposit') {
    if (obj.metadata.hold !== '1' || booking.deposit_status !== 'pending' || booking.stripe_checkout_session_id !== obj.id) return 'ignored';
    await supabase.from('bookings').update({
      deposit_status: 'none', status: 'cancelled', cancelled_at: new Date().toISOString(),
    }).eq('id', booking.id);
    return 'booking without deposit cancelled';
  }

  if (event.type === 'checkout.session.completed' && kind === 'booking_payment') {
    if (obj.payment_status !== 'paid' || booking.payment_status === 'paid') return 'ignored';
    // Online-payment bookings wait for Stripe before their texts go out
    // (optional "Pay now" bookings made before 2026-12-01 were texted straight away: sms_sent)
    const wasWaiting = booking.payment_status === 'pending' && (booking.payment_required || !booking.sms_sent);
    const update = {
      payment_status: 'paid',
      paid_at: new Date().toISOString(),
      stripe_payment_intent_id: obj.payment_intent,
      payment_amount: obj.amount_total,
      stripe_account_id: event.account,
    };
    // Paid after the hold ran out and the booking was cancelled: put it back if nobody took the time
    if (booking.status === 'cancelled') { update.status = 'confirmed'; update.cancelled_at = null; }
    await supabase.from('bookings').update(update).eq('id', booking.id);
    if ((wasWaiting || booking.status === 'cancelled') && hooks.onPaid) await hooks.onPaid(business, { ...booking, ...update });
    return 'booking paid';
  }

  if (event.type === 'checkout.session.expired' && kind === 'booking_payment') {
    if (booking.payment_status !== 'pending' || booking.stripe_checkout_session_id !== obj.id) return 'ignored';
    if (booking.payment_required) {
      await supabase.from('bookings').update({
        payment_status: 'none', status: 'cancelled', cancelled_at: new Date().toISOString(),
      }).eq('id', booking.id);
      return 'unpaid booking cancelled';
    }
    await supabase.from('bookings').update({ payment_status: 'pay_in_person' }).eq('id', booking.id);
    // Chose "Pay now" but left Stripe: confirmed to pay at the shop (with the deposit link if deposits are on)
    if (booking.status !== 'cancelled' && hooks.onPayLater) await hooks.onPayLater(business, { ...booking, payment_status: 'pay_in_person' });
    return 'pay in person';
  }

  if (event.type === 'charge.refunded' && obj.refunded) {
    await supabase.from('bookings').update({ payment_status: 'refunded' })
      .eq('id', booking.id).eq('payment_status', 'paid');
    return 'refunded';
  }

  return 'ignored';
}

// Asks Stripe about a booking's Checkout directly (when the customer comes back from
// paying), so a late or missed webhook never leaves a paid booking "pending".
async function syncBookingPayment(business, booking, hooks = {}) {
  if (!booking || booking.payment_status !== 'pending' || !booking.stripe_checkout_session_id) return 'nothing to check';
  const account = booking.stripe_account_id || business.stripe_connect_account_id;
  const session = await stripeFor(business).checkout.sessions.retrieve(booking.stripe_checkout_session_id, { stripeAccount: account });
  if (session.status !== 'complete') return 'not paid yet';
  return handleConnectEvent({ type: 'checkout.session.completed', account, data: { object: session } }, hooks);
}

// Same for the deposit card page (when the customer comes back from Stripe)
async function syncDeposit(business, booking, hooks = {}) {
  if (!booking || booking.deposit_status !== 'pending' || !booking.stripe_checkout_session_id) return 'nothing to check';
  const account = booking.stripe_account_id || business.stripe_connect_account_id;
  const session = await stripeFor(business).checkout.sessions.retrieve(booking.stripe_checkout_session_id, { stripeAccount: account });
  if (session.mode !== 'setup' || session.status !== 'complete') return 'not saved yet';
  return handleConnectEvent({ type: 'checkout.session.completed', account, data: { object: session } }, hooks);
}

// The open deposit page for a booking, or null
async function openDepositUrl(business, booking) {
  if (!booking.stripe_checkout_session_id) return null;
  const account = booking.stripe_account_id || business.stripe_connect_account_id;
  const session = await stripeFor(business).checkout.sessions.retrieve(booking.stripe_checkout_session_id, { stripeAccount: account });
  return session.mode === 'setup' && session.status === 'open' ? session.url : null;
}

module.exports = {
  syncBookingPayment, syncDeposit, openDepositUrl, depositText,
  stripeFor, modeFor, paymentsAvailable, connectReady, depositsActive, onlinePaymentMode,
  onboardingLink, refreshStatus, stripeDashboardLink, statusFromAccount,
  priceServices, payToken, readPayToken, createBookingCheckout, refundBooking,
  createDepositCheckout, chargeNoShow,
  constructConnectEvent, handleConnectEvent, PAY_WINDOW_MIN,
};
