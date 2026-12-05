'use strict';

/**
 * Security middleware shared by the server.
 *  - securityHeaders(): standard headers (helmet). No CSP: the dashboard loads
 *    React/Babel from a CDN and uses inline scripts.
 *  - limiters: per-IP limits on public endpoints that send texts/emails, create
 *    records or check passwords (brute force, SMS/email cost abuse).
 *  - vapiWebhookAuth(): only Vapi may call /webhook/booking (shared secret header).
 *  - escapeHtml(), jsonForScript(): for values put into HTML pages.
 */

const crypto = require('crypto');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

function securityHeaders() {
  return helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    // Logos/brand images may be loaded by emails and other sites
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // Google sign-in and Stripe Checkout are full-page redirects; keep popups working too
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  });
}

// Render sits behind Cloudflare: CF-Connecting-IP is the visitor; req.ip is the fallback
function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || req.ip || '');
}

function limiter({ windowMinutes, max, methods = ['POST'], message }) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => ipKeyGenerator(clientIp(req)),
    skip: req => !methods.includes(req.method),
    handler: (req, res) => {
      console.warn(`⚠️  Rate limit: ${req.method} ${req.path} from ${clientIp(req)}`);
      res.status(429).json({ error: message || 'Too many attempts. Please wait a few minutes and try again.' });
    },
  });
}

// path → limiter. Mounted with app.use(path, ...) before the routes.
const limiters = {
  '/auth/login':           limiter({ windowMinutes: 15, max: 10 }),
  '/auth/forgot-password': limiter({ windowMinutes: 60, max: 5 }),
  '/auth/reset-password':  limiter({ windowMinutes: 60, max: 10 }),
  '/auth/staff/set-password': limiter({ windowMinutes: 60, max: 10, methods: ['POST'] }),
  '/signup':               limiter({ windowMinutes: 60, max: 10 }), // also /signup/google
  '/api/book':             limiter({ windowMinutes: 60, max: 15, message: 'Too many booking attempts. Please call the shop or try again later.' }),
  '/q':                    limiter({ windowMinutes: 60, max: 15, message: 'Too many check-ins from this device. Please ask at the front desk.' }),
  '/deposit':              limiter({ windowMinutes: 15, max: 30, methods: ['GET'] }),
  '/line':                 limiter({ windowMinutes: 15, max: 150, methods: ['GET'] }), // place-in-line page refreshes every 15s
  '/intel/login':          limiter({ windowMinutes: 15, max: 10 }),
  '/admin/login':          limiter({ windowMinutes: 15, max: 10, methods: ['POST'] }),
  '/admin':                limiter({ windowMinutes: 15, max: 120, methods: ['GET', 'POST', 'PUT', 'DELETE'] }), // console + x-admin-key endpoints
};

function mountLimiters(app) {
  for (const [path, mw] of Object.entries(limiters)) app.use(path, mw);
}

// ── Vapi webhook ──────────────────────────────────────────────────────────────
// Vapi sends VAPI_WEBHOOK_SECRET in this header (set on every tool and assistant
// by vapiService.webhookServer()). Until VAPI_WEBHOOK_ENFORCE=true, a missing or
// wrong secret is only logged, so the rollout can be checked on real calls first.
const VAPI_SECRET_HEADER = 'x-bimbly-webhook-secret';

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function vapiWebhookAuth() {
  return (req, res, next) => {
    // Trimmed: a value pasted into Render can pick up a trailing newline or space
    const secret = String(process.env.VAPI_WEBHOOK_SECRET || '').trim();
    if (!secret) return next();
    const got = String(req.headers[VAPI_SECRET_HEADER] || '').trim();
    if (safeEqual(got, secret)) return next();
    const type = req.body?.message?.type || 'unknown';
    // Never log the values, only what's wrong
    const why = got ? `wrong secret (got ${got.length} chars, expected ${secret.length})` : 'no secret header';
    if (process.env.VAPI_WEBHOOK_ENFORCE === 'true') {
      console.warn(`⛔ Vapi webhook rejected: ${why}, type: ${type}, from ${clientIp(req)}`);
      return res.status(401).json({ error: 'Unauthorized' });
    }
    console.warn(`⚠️  Vapi webhook not verified (not enforced yet): ${why}, type: ${type}`);
    next();
  };
}

// ── HTML helpers ──────────────────────────────────────────────────────────────
function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// JSON safe to put inside <script>…</script> (a name containing "</script>" can't break out)
function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

module.exports = {
  securityHeaders, mountLimiters, limiters, vapiWebhookAuth, VAPI_SECRET_HEADER,
  escapeHtml, jsonForScript, safeEqual, clientIp,
};
