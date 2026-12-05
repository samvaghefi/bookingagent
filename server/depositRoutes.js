'use strict';
const log = require('./log');

// Public no-show deposit pages (/deposit/:token, success, cancel). No auth: the
// token is a signed JWT.

const express = require('express');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const payments = require('./paymentsService');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// ── Deposit routes (public, no auth) ─────────────────────────────────────────

router.get('/deposit/success', (req, res) => {
  res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deposit Confirmed</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>✅ You're all set!</h2><p>Your spot is secured! We look forward to seeing you.</p></div></body></html>`);
});

router.get('/deposit/cancel', (req, res) => {
  res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deposit Pending</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>No problem!</h2><p>Your link is still valid. Tap the link in your text message to submit your deposit.</p></div></body></html>`);
});

router.get('/deposit/:token', async (req, res, next) => {
  // /deposit/done and /deposit/back live in bookingPageRoutes
  if (req.params.token === 'done' || req.params.token === 'back') return next();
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

    // Deposits are saved on the shop's own Stripe account (Connect); never on Bimbly's
    if (!payments.depositsActive(business)) {
      return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No Deposit Needed</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb}div{text-align:center;max-width:400px;padding:2rem}</style></head><body><div><h2>No deposit needed</h2><p>Your booking stands. No card is needed to hold it.</p></div></body></html>`);
    }
    if (booking.deposit_status !== 'pending') {
      return res.redirect(require('./appUrl').customerUrl('/deposit/success'));
    }
    res.redirect(await payments.createDepositCheckout(business, booking));
  } catch (err) {
    log.error('GET /deposit/:token error:', err.message);
    res.status(500).send('Something went wrong. Please try again or contact us.');
  }
});

module.exports = router;
