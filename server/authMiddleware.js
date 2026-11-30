const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const { planAllowsStaff, isStaffAllowed, passwordVersion } = require('./staffAccess');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

// Paths that bypass auth entirely
const SKIP_PATHS = [
  '/',
  '/health',
  '/signup',
  '/billing/webhook',
  '/billing/success',
  '/billing/cancel',
  '/billing/checkout',
  '/webhook/booking',
  '/auth/google',
  '/auth/google/callback',
  '/auth/dashboard/google',
  '/auth/dashboard/callback',
  '/auth/dashboard/login',
  '/auth/logout',
  '/auth/login',
  '/auth/forgot-password',
  '/auth/forgot-password-page',
  '/auth/reset-password',
  '/api/businesses',   // legacy internal endpoints (secured at network level)
];

// Admin console → shop health: when the shop last used its dashboard (owner or team).
// At most one write per shop per hour; never blocks or fails a request.
const SEEN_EVERY_MS = 60 * 60 * 1000;
const lastSeenWrite = new Map();
function touchLastSeen(businessId, now = Date.now()) {
  if (now - (lastSeenWrite.get(businessId) || 0) < SEEN_EVERY_MS) return false;
  lastSeenWrite.set(businessId, now);
  Promise.resolve()
    .then(() => supabase.from('businesses').update({ last_seen_at: new Date(now).toISOString() }).eq('id', businessId))
    .then(r => { if (r && r.error) throw r.error; })
    .catch(err => console.error('last_seen_at write failed:', err.message));
  return true;
}

async function authMiddleware(req, res, next) {
  const skip = SKIP_PATHS.some(p => req.path === p || req.path.startsWith(p + '/'));
  if (skip || !req.path.startsWith('/api/')) return next();

  // Accept token from either cookie (legacy) or Authorization: Bearer header (React dashboard)
  const bearerToken = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  const token = bearerToken || req.cookies?.bimbly_session;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    // Only sign-in sessions: one-time tokens (calendar connect, password reset, ...) carry a purpose
    if (decoded.purpose || !decoded.businessId) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    let staff = null;
    if (decoded.role === 'staff') {
      const { data } = await supabase.from('staff_accounts').select('*').eq('id', decoded.staffId).single();
      // Removed, moved to another shop, or the owner changed the password → sign in again
      if (!data || data.business_id !== decoded.businessId || passwordVersion(data) !== decoded.pwv) {
        return res.status(401).json({ error: 'Your sign-in has changed. Please sign in again.' });
      }
      staff = data;
    }

    const { data: business, error } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', decoded.businessId)
      .single();

    if (error || !business) {
      return res.status(401).json({ error: 'Business not found' });
    }

    if (staff) {
      if (!planAllowsStaff(business.plan)) {
        return res.status(401).json({ error: 'Team member sign-in is part of the Starter and Pro plans.' });
      }
      if (!isStaffAllowed(req.method, req.path)) {
        return res.status(403).json({ error: 'Only the shop owner can do that.' });
      }
      req.staff = { id: staff.id, name: staff.member_name, email: staff.email };
    }

    req.business = business;
    touchLastSeen(business.id);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

module.exports = authMiddleware;
module.exports.touchLastSeen = touchLastSeen;
