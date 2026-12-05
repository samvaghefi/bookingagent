'use strict';
const log = require('./log');

/**
 * Bimbly admin console — /admin (sign in at /admin/login).
 *
 * For the Bimbly owner only: how the business is doing (revenue, costs, profit,
 * MRR) and how each shop is doing (calls, minutes, bookings by channel, customers
 * from Bimbly, profit or loss). Separate from shop sign-ins: accounts live in
 * admin_accounts (bcrypt hash; create or change one with scripts/create-admin.js),
 * and the session is its own httpOnly cookie, scoped to /admin.
 * The older /admin/* endpoints in index.js keep using the x-admin-key header.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const { authHead, LOGO } = require('./authPageStyles');
const { escapeHtml } = require('./security');
const { loadReport } = require('./adminData');
const { adminPage } = require('./adminPage');
const { mountReportRoutes } = require('./adminReports');
const { mountCallRoutes } = require('./adminCalls');
const { mountFixedCostRoutes } = require('./adminFixedCosts');

const router = express.Router();
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const COOKIE = 'bimbly_admin';
const SESSION_HOURS = 12;
const cookieOpts = () => ({
  httpOnly: true, sameSite: 'strict', path: '/admin',
  secure: process.env.NODE_ENV === 'production',
  maxAge: SESSION_HOURS * 60 * 60 * 1000,
});
// Compared against when there's no such account, so timing doesn't reveal which emails exist
const DUMMY_HASH = bcrypt.hashSync('no-such-admin-account', 10);
const pwv = account => String(new Date(account.password_changed_at).getTime());

function loginPage(error = '') {
  return `<!DOCTYPE html><html lang="en"><head>${authHead('Admin sign in | Bimbly')}</head><body>
  <div class="card-page"><div class="card-wrap">${LOGO}<div class="card">
    <h1>Bimbly admin</h1>
    <p class="sub">For the Bimbly team only. Shops sign in at the dashboard.</p>
    ${error ? `<div class="banner" role="alert">${escapeHtml(error)}</div>` : ''}
    <form method="POST" action="/admin/login">
      <div class="field"><label for="email">Email</label><input type="email" id="email" name="email" required autocomplete="username"></div>
      <div class="field"><label for="password">Password</label><input type="password" id="password" name="password" required autocomplete="current-password"></div>
      <button type="submit">Sign in</button>
    </form>
  </div></div></div></body></html>`;
}

async function findAccount(email) {
  const { data, error } = await supabase.from('admin_accounts').select('*').eq('email', String(email || '').trim().toLowerCase()).maybeSingle();
  if (error) throw error;
  return data;
}

// Signed in as an admin? Sets req.admin, or answers 401 (API) / redirects (pages)
async function requireAdmin(req, res, next) {
  const deny = () => (req.path.startsWith('/admin/api/')
    ? res.status(401).json({ error: 'Please sign in again.' })
    : res.redirect('/admin/login'));
  const token = req.cookies && req.cookies[COOKIE];
  if (!token || !process.env.JWT_SECRET) return deny();
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET);
    if (claims.purpose !== 'admin' || !claims.adminId) return deny();
    const { data: account } = await supabase.from('admin_accounts').select('id, email, password_changed_at').eq('id', claims.adminId).maybeSingle();
    if (!account || pwv(account) !== claims.pwv) return deny(); // new password signs everyone out
    req.admin = { id: account.id, email: account.email };
    return next();
  } catch {
    return deny();
  }
}

router.get('/admin/login', (req, res) => {
  res.set('Cache-Control', 'no-store').send(loginPage());
});

router.post('/admin/login', async (req, res) => {
  const { email, password } = req.body || {};
  const fail = () => res.status(401).set('Cache-Control', 'no-store').send(loginPage('That email and password don’t match an admin account.'));
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) return fail();
  try {
    const account = await findAccount(email);
    const ok = await bcrypt.compare(password, account ? account.password_hash : DUMMY_HASH);
    if (!account || !ok) {
      log.warn(`⚠️  Admin sign-in failed for ${String(email).slice(0, 80)}`);
      return fail();
    }
    const token = jwt.sign({ purpose: 'admin', adminId: account.id, pwv: pwv(account) }, process.env.JWT_SECRET, { expiresIn: `${SESSION_HOURS}h` });
    await supabase.from('admin_accounts').update({ last_login_at: new Date().toISOString() }).eq('id', account.id);
    log.info(`🔐 Admin signed in: ${account.email}`);
    res.cookie(COOKIE, token, cookieOpts());
    return res.redirect(303, '/admin');
  } catch (err) {
    log.error('POST /admin/login error:', err.message);
    return res.status(500).send(loginPage('Something went wrong. Please try again.'));
  }
});

router.get('/admin/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/admin' });
  res.redirect('/admin/login');
});

router.get(['/admin', '/admin/'], requireAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store').send(adminPage({ email: req.admin.email }));
});

router.get('/admin/api/report', requireAdmin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await loadReport(String(req.query.period || 'this_month')));
  } catch (err) {
    log.error('GET /admin/api/report error:', err.message);
    res.status(500).json({ error: 'Couldn’t load the numbers just now. Try again in a minute.' });
  }
});

// Leave a shop out of the totals (your own test shops), or count it again
router.post('/admin/api/shops/:id/exclude', requireAdmin, async (req, res) => {
  const exclude = !!(req.body && req.body.exclude);
  const { data, error } = await supabase.from('businesses').update({ admin_exclude: exclude }).eq('id', req.params.id).select('id').maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Shop not found.' });
  log.info(`Admin ${req.admin.email}: shop ${req.params.id} ${exclude ? 'left out of' : 'counted in'} totals`);
  res.json({ success: true, exclude });
});

// Market research tab: daily intel + research reports
mountReportRoutes(router, requireAdmin);
// Calls tab: how each AI call ended, with transcript
mountCallRoutes(router, requireAdmin);
// Fixed costs tab: monthly running costs, subtracted from profit
mountFixedCostRoutes(router, requireAdmin);

module.exports = router;
module.exports.requireAdmin = requireAdmin;
module.exports.COOKIE = COOKIE;
