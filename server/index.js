// Tests set their own env (tests/setup.js): never load the real .env there
if (process.env.NODE_ENV !== 'test') require('dotenv').config({ quiet: true });
const log = require('./log');
// Env vars: see CLAUDE.md → Environment Variables. Startup warns about missing ones.
const express = require('express');
const path = require('path');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const security = require('./security');
const jobs = require('./jobs');

const app = express();

// dashboard.bimblyai.com (APP_URL): "/" is the dashboard, "/login" signs in, and
// old Render page links forward there. Must run before every other route.
app.use(require('./appUrl').hostRouting());

// Security headers, and per-IP limits on public endpoints (see server/security.js)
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

// Stripe webhooks need the raw body: these routers come before express.json()
app.use(require('./billingRoutes'));
app.use(require('./depositRoutes'));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use(require('./webhookRoutes'));
app.use(require('./signupRoutes'));
app.use(require('./queueRoutes'));
app.use(require('./authRoutes'));
app.use(require('./bookingPageRoutes'));
app.use(require('./logoRoutes'));
app.use(require('./exportRoutes'));
app.use(require('./calendarRoutes'));
app.use(require('./dashboardRoutes'));
app.use(require('./adminRoutes'));
app.use(require('./adminOpsRoutes'));

// ── Dashboard SPA ─────────────────────────────────────────────────────────────
// The page + the app bundle (built from dashboard/src at startup), then static
// files (style.css, plans.js, brand/). src/ is source only and never served.
app.use(require('./dashboardBundle').routes(express));
app.use('/dashboard/src', (req, res) => res.status(404).end());
app.use('/dashboard', express.static(path.join(__dirname, '..', 'dashboard'), { index: false }));
app.get('/dashboard/login', (req, res) => {
  res.redirect(require('./appUrl').loginUrl());
});


// Health check
app.get('/', (req, res) => {
  res.json({ 
    status: 'BookingAgent API is running',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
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

// Settings the server can't work without: warn loudly at startup
const REQUIRED_ENV = {
  STRIPE_WEBHOOK_SECRET: 'webhook signature verification disabled',
  JWT_SECRET: 'dashboard sign-in will fail',
  STRIPE_SOLO_PRICE_ID: 'Solo plan signups will fail',
  STRIPE_STARTER_PRICE_ID: 'Starter plan signups will fail',
  STRIPE_PRO_PRICE_ID: 'Pro plan signups will fail',
  VAPI_API_KEY: 'Vapi assistant provisioning will fail',
  ADMIN_SECRET: '/admin endpoints will return 403',
};

function start() {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    jobs.start();
    log.info(`🚀 BookingAgent server running on port ${PORT} (${process.env.NODE_ENV}, Node ${process.version})`);
    if (process.env.TEST_MODE === 'true') {
      log.warn('⚠️  TEST MODE ACTIVE — Stripe sandbox; Twilio/Vapi still use live credentials');
    }
    for (const [key, effect] of Object.entries(REQUIRED_ENV)) {
      if (!process.env[key]) log.warn(`⚠️  ${key} is not set — ${effect}`);
    }
  });
}

if (require.main === module) start();

module.exports = app;
