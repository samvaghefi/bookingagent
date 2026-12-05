'use strict';

// Self-serve signup: GET /signup forwards to the website form; POST /signup
// creates the business and returns a Stripe Checkout URL.

const express = require('express');
const bcrypt = require('bcryptjs');
const { createCheckoutSession } = require('./billingService');
const { createBusiness } = require('./signupService');
const { validateSignup } = require('./signupValidation');

const router = express.Router();

// ── Signup routes ──────────────────────────────────────────────────────────

// GET /signup — the signup form lives on the website; send people there.
// (The old form here didn't collect a password, so it can't create usable accounts.)
router.get('/signup', (req, res) => {
  const plan = ['solo', 'starter', 'pro'].includes(req.query.plan) ? `?plan=${req.query.plan}` : '';
  res.redirect(302, `https://bimblyai.com/signup${plan}`);
});

// POST /signup — create business and return Stripe checkout URL
router.post('/signup', async (req, res) => {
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

module.exports = router;
