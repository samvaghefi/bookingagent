const express  = require('express');
const { buildMenu, sortServices, splitServiceNames } = require('./serviceMenu');
const path     = require('path');
const fs       = require('fs');
const { createClient } = require('@supabase/supabase-js');
const { DateTime } = require('luxon');
const { createCalendarEvent } = require('./calendarService');
const availability = require('./availabilityService');
const { sendCustomerSMS, sendOwnerEmail, sendDepositSMS } = require('./notificationService');
const { maybeScheduleReminder }            = require('./reminderService');
const { createDepositToken }               = require('./depositService');
const payments                             = require('./paymentsService');
const { customerUrl }                      = require('./appUrl');
const { ensureClient, isReturningCustomer } = require('./clientService'); // already exists at server/depositService.js

const router   = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── GET /book/:slug ───────────────────────────────────────────────────────────
// Resolves slug → businessId, injects window.__BOOKING_CONFIG__, serves wizard HTML.
router.get('/book/:slug', async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, name, is_active')
      .eq('booking_slug', req.params.slug)
      .single();

    if (error || !business) return res.status(404).send('Booking page not found.');
    if (!business.is_active)  return res.status(404).send('This booking page is not available.');

    const htmlPath = path.join(__dirname, '..', 'public', 'book', 'index.html');
    let html = fs.readFileSync(htmlPath, 'utf8');
    const config = require('./security').jsonForScript({ businessId: business.id, businessName: business.name });
    html = html.replace('</head>', `<script>window.__BOOKING_CONFIG__ = ${config};</script>\n</head>`);
    res.send(html);
  } catch (err) {
    console.error('GET /book/:slug error:', err.message);
    res.status(500).send('Server error.');
  }
});

// ── GET /legal/:page ──────────────────────────────────────────────────────────
// Customer-facing terms, privacy notice and cookie notice linked from the booking page.
const LEGAL_PAGES = new Set(['terms', 'privacy', 'cookies']);
router.get('/legal/:page', (req, res) => {
  if (!LEGAL_PAGES.has(req.params.page)) return res.status(404).send('Page not found.');
  res.sendFile(path.join(__dirname, '..', 'public', 'legal', `${req.params.page}.html`));
});

// ── GET /api/book/:businessId/info ────────────────────────────────────────────
// Public: returns business info + services needed to render the booking wizard.
router.get('/api/book/:businessId/info', async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, name, address, business_hours, barbers, team_members, timezone, business_type, logo_url, deposit_enabled, deposit_amount, payments_mode, stripe_connect_account_id, stripe_connect_status, online_payment, province, collect_sales_tax')
      .eq('id', req.params.businessId)
      .eq('is_active', true)
      .single();

    if (error || !business) return res.status(404).json({ error: 'Business not found.' });

    const { data: services } = await supabase
      .from('services')
      .select('id, name, price, duration_minutes, description, category, subcategory, sort_order')
      .eq('business_id', req.params.businessId)
      .eq('is_active', true)
      .order('name');
    const sorted = sortServices(services || []);

    // Normalise team members: prefer team_members column, fall back to barbers
    const rawMembers = business.team_members || business.barbers || [];
    const teamMembers = rawMembers.map(m =>
      typeof m === 'string' ? { name: m, role: '', calendarId: '' } : { role: '', calendarId: '', ...m }
    ).filter(m => m.name);

    res.json({
      business: {
        id:              business.id,
        name:            business.name,
        address:         business.address,
        business_hours:  business.business_hours || {},
        timezone:        business.timezone || 'America/Toronto',
        business_type:   business.business_type || '',
        barbers:         teamMembers,
        team_members:    teamMembers,
        logo_url:        business.logo_url || null,
        deposit_enabled: payments.depositsActive(business),
        deposit_amount:  payments.depositsActive(business) ? business.deposit_amount : null,
        online_payment:  payments.onlinePaymentMode(business),
        // Sales tax added to online payments (menu prices are before tax)
        sales_tax:       payments.onlinePaymentMode(business) === 'off' ? [] : require('./salesTax').taxRates(business),
      },
      services: sorted,
      // Grouped for display: categories → sub-categories → services (ids only; details are in services)
      menu: buildMenu(sorted).categories.map(c => ({
        name: c.name,
        count: c.count,
        entries: c.entries.map(e => (e.type === 'group'
          ? { type: 'group', name: e.name, services: e.services.map(x => ({ id: x.service.id, label: x.label })) }
          : { type: 'service', id: e.service.id, label: e.label })),
      })),
    });
  } catch (err) {
    console.error('GET /api/book/:businessId/info error:', err.message);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ── GET /api/book/:businessId/availability ────────────────────────────────────
// Public: returns time slots for a given date blocking booked slots + calendar busy times.
// Query params: date (YYYY-MM-DD), duration (minutes, default 60), barberName (optional)
router.get('/api/book/:businessId/availability', async (req, res) => {
  const { date, barberName } = req.query;
  const duration = parseInt(req.query.duration) || 60;

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date param required (YYYY-MM-DD).' });
  }

  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, business_hours, barbers, team_members, timezone, google_access_token, google_refresh_token')
      .eq('id', req.params.businessId)
      .single();

    if (error || !business) return res.status(404).json({ error: 'Business not found.' });

    // Same rules as phone bookings: hours, bookings, blocked time, Google Calendar
    const day = await availability.getDayAvailability(business, date, {
      durationMinutes: duration,
      service: req.query.service ? String(req.query.service).slice(0, 500) : undefined, // "A + B": who does it
      teamMember: barberName || undefined,
    });
    if (day.closed) return res.json({ slots: [], closed: true });

    // Past times aren't shown at all (as before); the rest come with available true/false
    const slots = day.slots
      .filter(s => s.reason !== 'past')
      .map(s => ({ time: s.time, available: s.available, freeMembers: s.available ? (s.freeMembers || []) : [] }));
    res.json({ slots, closed: false });
  } catch (err) {
    console.error('GET /api/book/:businessId/availability error:', err.message);
    res.status(500).json({ error: 'Server error.' });
  }
});

// ── POST /api/book/:businessId ────────────────────────────────────────────────
// Create a booking from the public wizard and trigger notifications.
router.post('/api/book/:businessId', async (req, res) => {
  const {
    customerName, customerPhone, customerEmail,
    service, appointmentDate, appointmentTime,
    preferredBarber, specialRequests, duration_minutes, payOnline,
  } = req.body;

  if (!customerName || !customerPhone || !service || !appointmentDate || !appointmentTime) {
    return res.status(400).json({ error: 'Missing required fields.' });
  }

  // Validate field formats
  if (typeof customerName !== 'string' || customerName.trim().length < 1 || customerName.trim().length > 100) {
    return res.status(400).json({ error: 'Invalid customer name.' });
  }
  if (!/^\+?[\d\s\-().]{7,20}$/.test(customerPhone)) {
    return res.status(400).json({ error: 'Invalid phone number.' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate)) {
    return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD).' });
  }
  if (!/^\d{2}:\d{2}$/.test(appointmentTime)) {
    return res.status(400).json({ error: 'Invalid time format (HH:MM).' });
  }
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    return res.status(400).json({ error: 'Invalid email address.' });
  }
  const safeDuration = parseInt(duration_minutes);
  if (duration_minutes !== undefined && (isNaN(safeDuration) || safeDuration < 5 || safeDuration > 480)) {
    return res.status(400).json({ error: 'Invalid duration.' });
  }

  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', req.params.businessId)
      .single();

    if (error || !business) return res.status(404).json({ error: 'Business not found.' });

    // Re-check the time right before saving (someone may have just taken it)
    try {
      const slot = await availability.checkSlot(business, {
        date: appointmentDate, time: appointmentTime, service,
        durationMinutes: duration_minutes ? safeDuration : undefined,
        teamMember: preferredBarber || undefined,
      });
      if (!slot.available) {
        return res.status(409).json({ error: 'Sorry, that time was just taken. Please pick another time.', reason: slot.reason });
      }
    } catch (checkErr) {
      console.error('Availability re-check failed, booking anyway:', checkErr.message);
    }

    const record = {
      business_id:      business.id,
      customer_name:    customerName,
      customer_phone:   customerPhone,
      customer_email:   customerEmail || null,
      service_ids:      splitServiceNames(service, await availability.loadServiceNames(business.id)),
      appointment_date: appointmentDate,
      appointment_time: appointmentTime + ':00',  // HH:MM → HH:MM:SS
      special_requests: specialRequests || null,
      preferred_barber: preferredBarber || null,
      duration_minutes: duration_minutes || 60,
      source:           'online',
      status:           'confirmed',
    };
    const returning = await isReturningCustomer(business, { name: customerName, phone: customerPhone });
    if (returning !== null) record.is_new_customer = !returning;

    // Online payment: 'required' always, 'optional' when the customer picked "Pay now".
    // The price comes from the shop's menu; a service with no price → pay at the shop.
    const payMode = payments.onlinePaymentMode(business);
    const priced = (payMode === 'required' || (payMode === 'optional' && payOnline === true))
      ? await payments.priceServices(business, record.service_ids || [])
      : null;
    record.payment_status   = priced ? 'pending' : (payMode === 'off' ? 'none' : 'pay_in_person');
    record.payment_required = !!priced && payMode === 'required';
    record.payment_amount   = priced ? priced.total : null;
    record.tax_amount       = priced ? priced.tax : null;
    // A card hold for no-shows only when they aren't paying in full now
    const wantsDeposit = payments.depositsActive(business) && !priced;
    record.deposit_status = wantsDeposit ? 'pending' : 'none';

    const { data: booking, error: insertErr } = await supabase
      .from('bookings')
      .insert(record)
      .select()
      .single();

    if (insertErr) throw insertErr;

    // Add the customer to the shop's client list (never blocks the booking)
    await ensureClient(business.id, { name: booking.customer_name, phone: booking.customer_phone });

    // Texts, owner email and calendar wait while the customer is on Stripe: until they've
    // paid (or, for "Pay now" when paying is optional, until they give up and pay at the
    // shop) and, with deposits on, until their card is saved. Otherwise they'd get
    // "you're booked" before finishing, and leaving Stripe would skip the deposit.
    if (!priced && !wantsDeposit) notifyBooking(business, booking);

    if (priced) {
      try {
        const paymentUrl = await payments.createBookingCheckout(business, booking, priced);
        return res.json({ success: true, bookingId: booking.id, payment_required: true, payment_url: paymentUrl });
      } catch (payErr) {
        console.error('⚠️  Could not start online payment:', payErr.message);
        if (record.payment_required) {
          await supabase.from('bookings').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), payment_status: 'none' }).eq('id', booking.id);
          return res.status(502).json({ error: 'Online payment is not working right now, so the booking was not made. Please try again or call the shop.' });
        }
        await supabase.from('bookings').update({ payment_status: 'pay_in_person' }).eq('id', booking.id);
        notifyBooking(business, booking, { depositLink: payments.depositsActive(business) });
        return res.json({ success: true, bookingId: booking.id, payment_required: false, payment_failed: true });
      }
    }

    if (wantsDeposit) {
      // Straight to Stripe's card page; the booking is confirmed (texts) once the card is saved,
      // and released if they don't finish within 30 minutes
      try {
        const depositUrl = await payments.createDepositCheckout(business, booking, { hold: true });
        return res.json({ success: true, bookingId: booking.id, deposit_required: true, deposit_url: depositUrl });
      } catch (depErr) {
        console.error('⚠️  Could not start the deposit page:', depErr.message);
        // Keep the booking and text the deposit link instead
        notifyBooking(business, booking, { depositLink: true });
        return res.json({ success: true, bookingId: booking.id, deposit_required: false });
      }
    }

    res.json({ success: true, bookingId: booking.id, deposit_required: false });
  } catch (err) {
    console.error('POST /api/book/:businessId error:', err.message);
    res.status(500).json({ error: 'Failed to create booking. Please try again.' });
  }
});

// Confirmation text, owner email, calendar event, reminder (never throws, never blocks).
// depositLink: also text the no-show deposit link (they chose "Pay now", then left Stripe
// without paying, so their card was never saved).
function notifyBooking(business, booking, { depositLink = false } = {}) {
  (async () => {
    try {
      await sendCustomerSMS(business, booking);
      if (depositLink) {
        await supabase.from('bookings').update({ deposit_status: 'pending' }).eq('id', booking.id);
        await sendDepositSMS(booking.customer_phone, booking.customer_name, business.name,
          business.deposit_amount / 100, customerUrl(`/deposit/${createDepositToken(booking)}`), business.twilio_phone);
      }
      await sendOwnerEmail(business, booking);
      await createCalendarEvent(business, booking);
      await maybeScheduleReminder(business, booking);
      await supabase.from('bookings')
        .update({ sms_sent: true, email_sent: true })
        .eq('id', booking.id);
    } catch (e) {
      console.error('⚠️  Online booking notification error:', e.message);
    }
  })();
}

// ── Pay-online pages (server/payPages.js) ────────────────────────────────────
const payPages = require('./payPages');

async function bookingAndShop(bookingId) {
  const { data: booking } = await supabase.from('bookings').select('*').eq('id', bookingId).maybeSingle();
  if (!booking) return {};
  const { data: business } = await supabase.from('businesses').select('*').eq('id', booking.business_id).maybeSingle();
  return { booking, business };
}

// After Stripe. Bimbly asks Stripe directly too, so a late webhook doesn't matter;
// while still unconfirmed the page reloads itself every few seconds.
router.get('/pay/done', async (req, res) => {
  let bookingId;
  const token = String(req.query.t || '');
  try { bookingId = payments.readPayToken(token); } catch {
    return res.status(400).send(payPages.messagePage(null, 'This link has expired', 'Check your text messages for your booking details.'));
  }
  let { booking, business } = await bookingAndShop(bookingId);
  if (!booking || !business) return res.status(404).send(payPages.messagePage(null, 'Booking not found', 'Please contact the shop.'));
  try {
    const r = await payments.syncBookingPayment(business, booking, { onPaid: notifyBooking });
    if (r === 'booking paid') ({ booking } = await bookingAndShop(bookingId));
  } catch (e) {
    console.error('⚠️  Could not check the payment with Stripe:', e.message);
  }
  if (booking.status === 'cancelled') {
    return res.send(payPages.messagePage(business, 'Booking not held', 'The time was released because payment wasn\'t completed in time. Please book again.', payPages.bookAgainLink(business)));
  }
  res.send(payPages.confirmationPage(business, booking, { icsHref: `/pay/ics?t=${encodeURIComponent(token)}` }));
});

// After Stripe's deposit card page (success). Asks Stripe directly too, like /pay/done.
router.get('/deposit/done', async (req, res) => {
  let bookingId;
  try { bookingId = payments.readPayToken(String(req.query.t || '')); } catch {
    return res.status(400).send(payPages.messagePage(null, 'This link has expired', 'Check your text messages for your booking details.'));
  }
  let { booking, business } = await bookingAndShop(bookingId);
  if (!booking || !business) return res.status(404).send(payPages.messagePage(null, 'Booking not found', 'Please contact the shop.'));
  try {
    const r = await payments.syncDeposit(business, booking, { onPaid: notifyBooking });
    if (r === 'deposit secured') ({ booking } = await bookingAndShop(bookingId));
  } catch (e) {
    console.error('⚠️  Could not check the deposit with Stripe:', e.message);
  }
  if (booking.status === 'cancelled') {
    return res.send(payPages.messagePage(business, 'Booking not held', "The time was released because the card wasn't added in time. Please book again.", payPages.bookAgainLink(business)));
  }
  res.send(payPages.confirmationPage(business, booking, { icsHref: `/pay/ics?t=${encodeURIComponent(String(req.query.t))}` }));
});

// Stripe's "back" link from the deposit card page
router.get('/deposit/back', async (req, res) => {
  let bookingId;
  try { bookingId = payments.readPayToken(String(req.query.t || '')); } catch {
    return res.status(400).send(payPages.messagePage(null, 'This link has expired', 'If you still want the appointment, please book again.'));
  }
  try {
    const { booking, business } = await bookingAndShop(bookingId);
    if (!booking || !business) return res.status(404).send(payPages.messagePage(null, 'Booking not found', 'Please contact the shop.'));
    if (booking.deposit_status === 'secured') return res.redirect(303, `/deposit/done?t=${encodeURIComponent(String(req.query.t))}`);
    if (booking.status === 'cancelled') {
      return res.send(payPages.messagePage(business, 'Booking not held', "The time was released because the card wasn't added in time. Please book again.", payPages.bookAgainLink(business)));
    }
    const url = booking.deposit_status === 'pending' && payments.depositsActive(business) && await payments.openDepositUrl(business, booking);
    if (!url) return res.send(payPages.messagePage(business, "You're booked", `Your appointment on ${payPages.whenText(business, booking)} is confirmed.`, null, 'ok'));
    const amt = `$${(business.deposit_amount / 100).toFixed(2).replace(/\.00$/, '')}`;
    res.send(payPages.messagePage(business, 'Card not added yet',
      `Your time is held for ${payments.PAY_WINDOW_MIN} minutes. Add a card to confirm your appointment. It's only charged ${amt} if you miss your appointment.`,
      { href: url, label: 'Add card' }, 'wait'));
  } catch (err) {
    console.error('GET /deposit/back error:', err.message);
    res.status(500).send(payPages.messagePage(null, 'Something went wrong', 'Please try again in a moment or contact the shop.'));
  }
});

// Calendar file for the confirmation page
router.get('/pay/ics', async (req, res) => {
  let bookingId;
  try { bookingId = payments.readPayToken(String(req.query.t || '')); } catch { return res.status(400).send('Link expired.'); }
  const { booking, business } = await bookingAndShop(bookingId);
  if (!booking || !business) return res.status(404).send('Not found.');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="appointment.ics"');
  res.send(payPages.icsFile(business, booking));
});

// Resume or retry paying for a booking (Stripe's "back" link, or a second try)
router.get('/pay/:token', async (req, res) => {
  let bookingId;
  try { bookingId = payments.readPayToken(req.params.token); } catch {
    return res.status(400).send(payPages.messagePage(null, 'This link has expired', 'If you still want the appointment, please book again.'));
  }
  try {
    const { booking, business } = await bookingAndShop(bookingId);
    if (!booking || !business) return res.status(404).send(payPages.messagePage(null, 'Booking not found', 'Please contact the shop.'));
    if (booking.payment_status === 'paid') return res.redirect(303, `/pay/done?t=${encodeURIComponent(req.params.token)}`);
    if (booking.status === 'cancelled') {
      return res.send(payPages.messagePage(business, 'Booking not held', 'The time was released because payment wasn\'t completed in time. Please book again.', payPages.bookAgainLink(business)));
    }
    const atShop = () => res.send(payPages.messagePage(business, "You're booked",
      `Your appointment on ${payPages.whenText(business, booking)} is confirmed. You can pay at the shop.`, null, 'ok'));
    if (booking.payment_status !== 'pending' || !payments.connectReady(business)) return atShop();
    const priced = await payments.priceServices(business, booking.service_ids || []);
    if (!priced) return atShop();
    const url = await payments.createBookingCheckout(business, booking, priced);
    if (req.query.cancelled) {
      return booking.payment_required
        ? res.send(payPages.messagePage(business, 'Payment not finished', `Your time is held for ${payments.PAY_WINDOW_MIN} minutes. Pay now to confirm your appointment.`, { href: url, label: 'Pay now' }, 'wait'))
        : res.send(payPages.messagePage(business, "You're still booked", `Your appointment on ${payPages.whenText(business, booking)} is confirmed. You can pay at the shop, or pay online now.`, { href: url, label: 'Pay online now' }, 'ok'));
    }
    res.redirect(303, url);
  } catch (err) {
    console.error('GET /pay/:token error:', err.message);
    res.status(500).send(payPages.messagePage(null, 'Something went wrong', 'Please try again in a moment or contact the shop.'));
  }
});

module.exports = router;
module.exports.notifyBooking = notifyBooking;
