'use strict';

/**
 * Where shop owners use Bimbly (the dashboard and sign-in pages).
 *
 * Set APP_URL in Render to the dashboard's own domain, e.g.
 *   APP_URL=https://dashboard.bimblyai.com
 * Until it's set, everything stays on the Render address (no behaviour change).
 *
 * On a custom domain the dashboard lives at the root ("/", "/#/settings") and
 * sign-in at "/login". Old Render dashboard links forward there. API routes,
 * webhooks (Vapi, Stripe) and Google OAuth callbacks keep working on both hosts.
 */

const RENDER_URL = 'https://bookingagent-gmo2.onrender.com';
const WEBSITE_URL = 'https://bimblyai.com';

// First path segments that are real routes, so they can't be short booking links
// (a shop with one of these as its slug still works at /book/<slug>)
const RESERVED = new Set([
  'api', 'auth', 'billing', 'book', 'dashboard', 'deposit', 'login', 'logout',
  'q', 'signup', 'webhook', 'admin', 'favicon.ico', 'robots.txt', 'legal', 'pay', 'line',
]);

function trim(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function config() {
  const appUrl = trim(process.env.APP_URL) || RENDER_URL;
  let host = '';
  try { host = new URL(appUrl).host.toLowerCase(); } catch { /* bad value → treat as not custom */ }
  const custom = !!host && !/\.onrender\.com$/.test(host) && !/^localhost(:\d+)?$/.test(host);
  return { appUrl, host, custom };
}

/**
 * Where customers go (online booking page, deposit links, walk-in check-in).
 *
 * Set BOOKING_URL in Render, e.g. BOOKING_URL=https://book.bimblyai.com
 * Then booking pages are https://book.bimblyai.com/<slug>, and deposit and
 * walk-in links use that domain. Old links forward there. Until it's set,
 * everything stays on the Render address.
 */
function bookingConfig() {
  const set = trim(process.env.BOOKING_URL);
  const url = set || trim(process.env.BASE_URL) || RENDER_URL;
  let host = '';
  try { host = new URL(url).host.toLowerCase(); } catch { /* bad value */ }
  const custom = !!set && !!host && !/\.onrender\.com$/.test(host) && !/^localhost(:\d+)?$/.test(host);
  return { url, host, custom };
}

// A customer-facing link, e.g. customerUrl('/deposit/abc') or customerUrl('/q/<id>')
function customerUrl(pathname) {
  return `${bookingConfig().url}${pathname}`;
}

// What goes before the slug in a booking page link
function bookingPagePrefix() {
  const { url, custom } = bookingConfig();
  return custom ? `${url}/` : `${url}/book/`;
}

function bookingPageUrl(slug) {
  const { url, custom } = bookingConfig();
  return custom && !RESERVED.has(slug) ? `${url}/${slug}` : `${url}/book/${slug}`;
}

// The dashboard, optionally with a query string (e.g. { token })
function dashboardUrl(query) {
  const { appUrl, custom } = config();
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  return custom ? `${appUrl}/${qs}` : `${appUrl}/dashboard/${qs}`;
}

// The sign-in page, optionally with a query string (e.g. { error: 'no_account' })
function loginUrl(query) {
  const { appUrl, custom } = config();
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  return custom ? `${appUrl}/login${qs}` : `${appUrl}/auth/dashboard/login${qs}`;
}

// Express middleware, mounted before all routes.
//  - On the dashboard domain: "/" serves the dashboard, "/login" the sign-in page,
//    "/logout" signs out. The long /auth/dashboard/login path forwards to /login.
//  - On the Render address: dashboard and sign-in pages forward to the dashboard domain.
function hostRouting() {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const { appUrl, host, custom } = config();
    const book = bookingConfig();

    const reqHost = String(req.headers.host || '').toLowerCase();
    const onRender = /\.onrender\.com$/.test(reqHost.replace(/:\d+$/, ''));
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';

    if (book.custom) {
      // The booking domain: "/<slug>" is the shop's booking page
      if (reqHost === book.host) {
        if (req.path === '/') return res.redirect(302, WEBSITE_URL);
        const short = req.path.match(/^\/([a-z0-9-]+)\/?$/);
        if (short && !RESERVED.has(short[1])) { req.url = `/book/${short[1]}${query}`; return next(); }
        const long = req.path.match(/^\/book\/([a-z0-9-]+)\/?$/);
        if (long && !RESERVED.has(long[1])) return res.redirect(301, `/${long[1]}${query}`);
        return next();
      }
      // Customer pages opened on the Render address or the dashboard domain move to the booking domain
      if (onRender || (custom && reqHost === host)) {
        const long = req.path.match(/^\/book\/([a-z0-9-]+)\/?$/);
        if (long) return res.redirect(301, `${bookingPageUrl(long[1])}${query}`);
        if (/^\/(deposit|q|pay|line)\/[^/]+\/?$/.test(req.path)) return res.redirect(301, `${book.url}${req.path}${query}`);
      }
    }

    if (!custom) return next();

    if (reqHost === host) {
      if (req.path === '/') { req.url = `/dashboard/${query}`; return next(); }
      if (req.path === '/login') { req.url = `/auth/dashboard/login${query}`; return next(); }
      if (req.path === '/logout') { req.url = `/auth/logout${query}`; return next(); }
      if (req.path === '/auth/dashboard/login') return res.redirect(302, `/login${query}`);
      if (req.path === '/dashboard' || req.path === '/dashboard/') return res.redirect(301, `/${query}`);
      return next();
    }

    // Anyone still on the Render address for a page (not the API) goes to the new domain
    if (onRender) {
      if (req.path === '/dashboard' || req.path === '/dashboard/') return res.redirect(301, `${appUrl}/${query}`);
      if (req.path === '/auth/dashboard/login') return res.redirect(301, `${appUrl}/login${query}`);
    }
    return next();
  };
}

module.exports = {
  dashboardUrl, loginUrl, hostRouting, config, RENDER_URL,
  bookingConfig, customerUrl, bookingPagePrefix, bookingPageUrl, RESERVED,
};
