const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const authMiddleware = require('./authMiddleware');
const { cancelSubscription, changeSubscriptionPlan, PLANS } = require('./billingService');
const payments = require('./paymentsService');
const { customerUrl, bookingPagePrefix, RESERVED } = require('./appUrl');
const QRCode = require('qrcode');
const queueService = require('./queueService');
const { rebuildAndPatchVapiPrompt } = require('./vapiService');
const { fetchAll } = require('./fetchAll');
const { sortServices, cleanLabel, cleanList, splitServiceNames } = require('./serviceMenu');
const { isLockedAccount, LOCKED_MESSAGE } = require('./lockedAccounts');
const bcrypt = require('bcryptjs');
const { DateTime } = require('luxon');

// Today's date (YYYY-MM-DD) in the shop's time zone
function shopToday(business) {
  const now = DateTime.now().setZone((business && business.timezone) || 'America/Toronto');
  return (now.isValid ? now : DateTime.now().setZone('America/Toronto')).toISODate();
}
const { passwordError, normalizeEmail } = require('./signupValidation');
const { planAllowsStaff } = require('./staffAccess');
const staffInvite = require('./staffInvite');
const availability = require('./availabilityService');
const { createCalendarEvent, deleteCalendarEvent, updateCalendarEvent } = require('./calendarService');
const { sendCustomerSMS, sendCancellationSMS, sendRescheduleSMS } = require('./notificationService');
const { maybeScheduleReminder } = require('./reminderService');
const { phoneKey, phoneVariants, toE164, ensureClient, sameName, bookingsByClient, statsByClient, isReturningCustomer } = require('./clientService');


const router = express.Router();
router.use(authMiddleware);

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
);

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

// ── Business ─────────────────────────────────────────────────────────────────

// GET /api/business — return authenticated business (no sensitive fields)
router.get('/api/business', async (req, res) => {
  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .select([
        'id', 'name', 'owner_name', 'email', 'phone', 'address',
        'business_hours', 'ai_name', 'business_type', 'billing_email',
        'subscription_status', 'trial_ends_at', 'stripe_customer_id',
        'stripe_subscription_id', 'is_active', 'created_at', 'call_recording_enabled', 'supported_languages',
        'twilio_phone', 'timezone', 'barbers', 'team_members', 'plan',
        'deposit_enabled', 'deposit_amount',
        'payments_mode', 'stripe_connect_account_id', 'stripe_connect_status', 'online_payment', 'collect_sales_tax', 'province',
        'queue_enabled', 'queue_notify_timeout',
        'booking_slug', 'logo_url'
      ].join(', '))
      .eq('id', req.business.id)
      .single();

    if (error) throw error;
    // Normalise team_members: merge from barbers if team_members is empty, add role field if missing
    const teamMembers = normalizeTeamMembers(business.team_members || business.barbers);
    const payInfo = {
      payments_available: payments.paymentsAvailable(business),
      payments_ready: payments.connectReady(business),
      deposits_active: payments.depositsActive(business),
    };
    delete business.stripe_connect_account_id;
    const out = { ...business, ...payInfo, team_members: teamMembers, barbers: teamMembers, account_locked: isLockedAccount(business.email), booking_link_prefix: bookingPagePrefix() };
    if (req.staff) {
      ['email', 'billing_email', 'stripe_customer_id', 'stripe_subscription_id', 'subscription_status', 'trial_ends_at',
        'payments_mode', 'stripe_connect_status', 'online_payment'].forEach(k => delete out[k]);
      out.viewer = { role: 'staff', name: req.staff.name, email: req.staff.email };
    } else {
      out.viewer = { role: 'owner', name: business.owner_name || '' };
    }
    res.json({ business: out });
  } catch (err) {
    console.error('GET /api/business error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/business — update allowed business fields
// Fields that require a Vapi system-prompt rebuild when changed:
const VAPI_PROMPT_FIELDS = new Set(['name', 'address', 'business_hours', 'ai_name', 'barbers', 'team_members', 'deposit_enabled', 'deposit_amount', 'timezone']);

// Rebuild the AI receptionist's prompt from what's saved (shop details + service menu).
// Syncs for one shop run one after another, so the last one always reads the latest
// data (the setup wizard saves the shop, then the menu, then asks for a sync).
// Resolves true when the assistant was updated, false when there's nothing to update.
const promptSyncs = new Map();
function syncAiPrompt(businessId) {
  const run = async () => {
    if (!process.env.VAPI_API_KEY) return false;
    const [{ data: fullBiz }, { data: services }] = await Promise.all([
      supabase.from('businesses').select('*').eq('id', businessId).single(),
      supabase.from('services').select('*').eq('business_id', businessId),
    ]);
    if (!fullBiz || !fullBiz.vapi_assistant_id) return false;
    await rebuildAndPatchVapiPrompt(fullBiz, services || []);
    return true;
  };
  const next = (promptSyncs.get(businessId) || Promise.resolve()).catch(() => {}).then(run);
  promptSyncs.set(businessId, next);
  next.catch(() => {}).finally(() => { if (promptSyncs.get(businessId) === next) promptSyncs.delete(businessId); });
  return next;
}

// Fire-and-forget version for saves that shouldn't wait on Vapi
function syncAiPromptLater(businessId, why) {
  syncAiPrompt(businessId).catch(err => console.error(`Vapi prompt sync after ${why} failed (non-fatal):`, err.message));
}

// Normalise a raw team_members/barbers value to [{name, role, calendarId}]
function normalizeTeamMembers(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(m =>
    typeof m === 'string'
      ? { name: m, role: '', calendarId: '' }
      : { role: '', calendarId: '', ...m }
  ).filter(m => m.name);
}

router.put('/api/business', async (req, res) => {
  const allowed = ['name', 'owner_name', 'phone', 'address', 'business_hours', 'ai_name', 'business_type', 'timezone', 'barbers', 'team_members', 'deposit_enabled', 'deposit_amount', 'queue_enabled', 'queue_notify_timeout', 'online_payment', 'collect_sales_tax'];
  const updates = {};
  allowed.forEach(field => {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  });
  if (updates.collect_sales_tax !== undefined) updates.collect_sales_tax = updates.collect_sales_tax === true;
  // Deposits and online payments go through the shop's own Stripe account only
  if (updates.online_payment !== undefined || updates.deposit_enabled === true) {
    const { data: shop } = await supabase.from('businesses')
      .select('payments_mode, stripe_connect_account_id, stripe_connect_status').eq('id', req.business.id).single();
    if (updates.online_payment !== undefined && !['off', 'optional', 'required'].includes(updates.online_payment)) {
      return res.status(400).json({ error: 'Choose off, optional or required.' });
    }
    if ((updates.deposit_enabled === true || (updates.online_payment && updates.online_payment !== 'off')) && !payments.connectReady(shop)) {
      return res.status(400).json({ error: 'Set up payments with Stripe first (Settings → Payments).' });
    }
  }
  if (updates.owner_name !== undefined) {
    updates.owner_name = String(updates.owner_name || '').trim().slice(0, 100) || null;
  }

  // Normalise team_members: write to both columns for transition period
  if (updates.team_members !== undefined) {
    updates.team_members = normalizeTeamMembers(updates.team_members);
    updates.barbers = updates.team_members;
  } else if (updates.barbers !== undefined) {
    updates.team_members = normalizeTeamMembers(updates.barbers);
    updates.barbers = updates.team_members;
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No valid fields to update.' });
  }

  try {
    const { data: business, error } = await supabase
      .from('businesses')
      .update(updates)
      .eq('id', req.business.id)
      .select('id, name, phone, address, business_hours, ai_name')
      .single();

    if (error) throw error;
    if (updates.team_members) await removeStaleLogins(req.business.id, updates.team_members);
    res.json({ business });

    // Fire-and-forget Vapi prompt rebuild if any Vapi-relevant field changed
    const needsVapiSync = Object.keys(updates).some(f => VAPI_PROMPT_FIELDS.has(f));
    if (needsVapiSync) syncAiPromptLater(req.business.id, 'business update');
  } catch (err) {
    console.error('PUT /api/business error:', err);
    res.status(500).json({ error: err.message || JSON.stringify(err) });
  }
});

// ── Team member sign-ins (Settings → Team) ───────────────────────────────────
// The owner gives a team member an email + password; the team member can't change
// them. Staff sessions can't reach these routes (not in staffAccess STAFF_ROUTES).

// Remove sign-ins of people taken off the team (never throws)
async function removeStaleLogins(businessId, team) {
  try {
    const names = new Set((team || []).map(m => String(m.name || '').trim().toLowerCase()));
    const { data } = await supabase.from('staff_accounts').select('id, member_name').eq('business_id', businessId);
    const stale = (data || []).filter(a => !names.has(String(a.member_name).trim().toLowerCase())).map(a => a.id);
    if (stale.length) {
      await supabase.from('staff_accounts').delete().in('id', stale);
      console.log(`🔒 Removed ${stale.length} team sign-in(s) for people no longer on the team (${businessId})`);
    }
  } catch (err) {
    console.error('removeStaleLogins error:', err.message);
  }
}

const loginOut = a => ({
  id: a.id, member_name: a.member_name, email: a.email, last_login_at: a.last_login_at, created_at: a.created_at,
  has_password: !!a.password_hash, invite_sent_at: a.invite_sent_at || null,
});

// Email the invite and note when it went out. → null, or a message for the owner
async function inviteAndRecord(business, account) {
  try {
    await staffInvite.sendInvite(business, account);
    await supabase.from('staff_accounts').update({ invite_sent_at: new Date().toISOString() }).eq('id', account.id);
    account.invite_sent_at = new Date().toISOString();
    return null;
  } catch (err) {
    console.error('Team invite email error:', err.response?.body?.errors?.[0]?.message || err.message);
    return 'The sign-in is saved, but we could not send the invite email. Open their sign-in and send the invite again in a minute.';
  }
}

// GET /api/team/logins — who can sign in
router.get('/api/team/logins', async (req, res) => {
  try {
    const { data, error } = await supabase.from('staff_accounts')
      .select('id, member_name, email, last_login_at, created_at, password_hash, invite_sent_at').eq('business_id', req.business.id);
    if (error) throw error;
    res.json({ logins: (data || []).map(loginOut), allowed: planAllowsStaff(req.business.plan) });
  } catch (err) {
    console.error('GET /api/team/logins error:', err.message);
    res.status(500).json({ error: 'We could not load team sign-ins. Please try again.' });
  }
});

// PUT /api/team/logins { memberName, email, password, invite } — give a team member a
// sign-in, or change its email and/or password. A new sign-in needs a password or an
// invite (invite: true emails them a "set your password" link). A new password signs
// them out everywhere.
router.put('/api/team/logins', async (req, res) => {
  const body = req.body || {};
  const memberName = String(body.memberName || '').trim();
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const invite = body.invite === true;

  if (!planAllowsStaff(req.business.plan)) {
    return res.status(403).json({ error: 'Team member sign-in is part of the Starter and Pro plans.' });
  }
  const team = normalizeTeamMembers(req.business.team_members || req.business.barbers);
  const idx = team.findIndex(m => m.name.trim().toLowerCase() === memberName.toLowerCase());
  if (idx < 0) return res.status(400).json({ error: 'Pick someone on your team. Save the team first if you just added them.' });
  if (idx === 0) return res.status(400).json({ error: 'That’s you. You already sign in with your own account.' });
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter their email address.' });
  if (password) {
    const pwErr = passwordError(password);
    if (pwErr) return res.status(400).json({ error: pwErr });
  }

  try {
    const { data: existing } = await supabase.from('staff_accounts').select('*')
      .eq('business_id', req.business.id).eq('member_name', team[idx].name).maybeSingle();
    if (!existing && !password && !invite) return res.status(400).json({ error: 'Send them an invite, or set a password for them.' });

    // The email must not belong to a shop owner or another team member
    const [{ data: owner }, { data: other }] = await Promise.all([
      supabase.from('businesses').select('id').eq('email', email).maybeSingle(),
      supabase.from('staff_accounts').select('id').eq('email', email).maybeSingle(),
    ]);
    if (owner || (other && (!existing || other.id !== existing.id))) {
      return res.status(409).json({ error: 'That email already signs in to Bimbly. Use a different one.' });
    }

    const changes = { email, member_name: team[idx].name };
    if (password) {
      changes.password_hash = await bcrypt.hash(password, 10);
      changes.password_changed_at = new Date().toISOString();
    }
    const q = existing
      ? supabase.from('staff_accounts').update(changes).eq('id', existing.id)
      : supabase.from('staff_accounts').insert({ ...changes, business_id: req.business.id });
    const { data: saved, error } = await q.select().single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'That email already signs in to Bimbly. Use a different one.' });
      throw error;
    }
    console.log(`🔑 Team sign-in ${existing ? 'updated' : 'created'} for ${saved.member_name} (${req.business.id})`);
    const inviteError = invite ? await inviteAndRecord(req.business, saved) : null;
    res.json({ login: loginOut(saved), inviteSent: invite && !inviteError, inviteError });
  } catch (err) {
    console.error('PUT /api/team/logins error:', err.message);
    res.status(500).json({ error: 'We could not save this sign-in. Please try again.' });
  }
});

// POST /api/team/logins/:id/invite — (re)send the invite email. If they already have a
// password it's a welcome with an optional "set your own password" link.
const INVITE_COOLDOWN_MS = 60 * 1000;
router.post('/api/team/logins/:id/invite', async (req, res) => {
  if (!planAllowsStaff(req.business.plan)) {
    return res.status(403).json({ error: 'Team member sign-in is part of the Starter and Pro plans.' });
  }
  try {
    const { data: account } = await supabase.from('staff_accounts').select('*')
      .eq('id', req.params.id).eq('business_id', req.business.id).maybeSingle();
    if (!account) return res.status(404).json({ error: 'Sign-in not found.' });
    if (account.invite_sent_at && Date.now() - new Date(account.invite_sent_at).getTime() < INVITE_COOLDOWN_MS) {
      return res.status(429).json({ error: 'An invite was just sent. Wait a minute before sending another.' });
    }
    const inviteError = await inviteAndRecord(req.business, account);
    if (inviteError) return res.status(502).json({ error: 'We could not send the invite email. Please try again in a minute.' });
    res.json({ login: loginOut(account) });
  } catch (err) {
    console.error('POST /api/team/logins/:id/invite error:', err.message);
    res.status(500).json({ error: 'We could not send the invite. Please try again.' });
  }
});

// DELETE /api/team/logins/:id — take away a team member's sign-in (signs them out)
router.delete('/api/team/logins/:id', async (req, res) => {
  try {
    const { data, error } = await supabase.from('staff_accounts').delete()
      .eq('id', req.params.id).eq('business_id', req.business.id).select();
    if (error) throw error;
    if (!data || !data.length) return res.status(404).json({ error: 'Sign-in not found.' });
    console.log(`🔒 Team sign-in removed for ${data[0].member_name} (${req.business.id})`);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/team/logins/:id error:', err.message);
    res.status(500).json({ error: 'We could not remove this sign-in. Please try again.' });
  }
});

// ── Bookings ──────────────────────────────────────────────────────────────────

// GET /api/bookings — fetch bookings with optional date filters
router.get('/api/bookings', async (req, res) => {
  const { date, from, to, limit = 50, sort } = req.query;

  try {
    let query = supabase
      .from('bookings')
      .select('*')
      .eq('business_id', req.business.id)
      .not('appointment_date', 'is', null); // skip old empty tool-call records
    // sort=recent: newest bookings first (by when they were made), for "Recent bookings"
    query = sort === 'recent'
      ? query.order('created_at', { ascending: false })
      : query.order('appointment_date', { ascending: false }).order('appointment_time', { ascending: false });
    query = query.limit(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500));

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      query = query.eq('appointment_date', date);
    } else if (from && to) {
      query = query.gte('appointment_date', from).lte('appointment_date', to);
    } else if (sort !== 'recent') {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      query = query.gte('appointment_date', thirtyDaysAgo.toISOString().split('T')[0]);
    }

    const { data: bookings, error } = await query;
    if (error) throw error;
    res.json({ bookings });
  } catch (err) {
    console.error('GET /api/bookings error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/bookings — the owner or a team member adds a booking by hand.
// Saved with source 'manual' and booked_by = the team member's name.
// Uses the same "is this time free?" check as calls and the booking page;
// if the time isn't free it answers 409 unless the request says force: true.
const SLOT_REASONS = {
  closed: 'The shop is closed that day.',
  outside_hours: "That's outside your opening hours.",
  past: 'That time has already passed.',
  blocked: "That time is blocked off on your calendar.",
  busy: 'That time is already booked.',
  member_busy: 'That team member is already booked then.',
  member_not_eligible: "That team member doesn't do this service (Settings → Services → Who does this).",
};

// A manual booking's length: the service's duration_minutes, else 60
async function manualDuration(businessId, service) {
  const { data: services } = await supabase
    .from('services')
    .select('name, duration_minutes')
    .eq('business_id', businessId);
  const match = (services || []).find(s => String(s.name).toLowerCase() === String(service).toLowerCase());
  return { match, duration: Number(match?.duration_minutes) || 60 };
}

// GET /api/bookings/check?date=&time=&service=&teamMember= — "Add a booking" asks
// while the shop fills it in: is this time free, and who on the team is?
// → { available, reason, error, alternatives, duration, members: [{ name, role, canDo, conflict, conflictShort }] }
// Only a warning: the shop can still book anyway (POST with force).
router.get('/api/bookings/check', async (req, res) => {
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const date = str(req.query.date);
  const time = str(req.query.time);
  const service = str(req.query.service);
  const teamMember = str(req.query.teamMember);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !DateTime.fromISO(date).isValid) return res.status(400).json({ error: 'Pick a date.' });
  if (!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Pick a time.' });
  try {
    const { duration } = await manualDuration(req.business.id, service);
    const slot = await availability.checkSlot(req.business, {
      date, time, service, durationMinutes: duration, teamMember: teamMember || undefined, withMembers: true,
    });
    res.json({
      available: !!slot.available,
      reason: slot.available ? null : slot.reason,
      error: slot.available ? '' : editClashText(slot.reason, slot.conflict, teamMember),
      alternatives: slot.alternatives || [],
      duration,
      members: (slot.members || []).map(m => ({ ...m, conflictShort: conflictShort(m.conflict) })),
    });
  } catch (err) {
    console.error('GET /api/bookings/check error:', err.message);
    res.status(500).json({ error: 'Couldn’t check the time.' });
  }
});

router.post('/api/bookings', async (req, res) => {
  const b = req.body || {};
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const customerName = str(b.customerName);
  const customerPhone = str(b.customerPhone);
  const customerEmail = str(b.customerEmail);
  const service = str(b.service);
  const date = str(b.date);
  const time = str(b.time);
  const teamMember = str(b.teamMember);
  const notes = str(b.notes);
  const bookedBy = req.staff ? req.staff.name : str(b.bookedBy); // a team member always books as themselves

  if (!customerName || customerName.length > 100) return res.status(400).json({ error: 'Enter the customer’s name.' });
  if (customerPhone && !/^\+?[\d\s\-().]{7,20}$/.test(customerPhone)) return res.status(400).json({ error: 'That phone number doesn’t look right.' });
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return res.status(400).json({ error: 'That email address doesn’t look right.' });
  if (!service || service.length > 100) return res.status(400).json({ error: 'Pick a service.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !DateTime.fromISO(date).isValid) return res.status(400).json({ error: 'Pick a date.' });
  if (!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Pick a time.' });
  if (notes.length > 500) return res.status(400).json({ error: 'Notes can be up to 500 characters.' });

  const members = normalizeTeamMembers(req.business.team_members || req.business.barbers).map(m => m.name).filter(Boolean);
  const ownerName = req.business.owner_name || '';
  const allowedBookers = new Set([...members, ownerName].filter(Boolean));
  if (!bookedBy || (!req.staff && allowedBookers.size && !allowedBookers.has(bookedBy))) {
    return res.status(400).json({ error: 'Pick who is adding this booking.' });
  }
  if (teamMember && members.length && !members.includes(teamMember)) {
    return res.status(400).json({ error: 'Pick a team member from your team.' });
  }

  try {
    const { match, duration } = await manualDuration(req.business.id, service);

    if (!b.force) {
      try {
        const slot = await availability.checkSlot(req.business, {
          date, time, service, durationMinutes: duration, teamMember: teamMember || undefined, withMembers: true,
        });
        if (!slot.available) {
          return res.status(409).json({
            error: editClashText(slot.reason, slot.conflict, teamMember),
            reason: slot.reason,
            alternatives: slot.alternatives || [],
          });
        }
      } catch (checkErr) {
        console.error('POST /api/bookings availability check failed, saving anyway:', checkErr.message);
      }
    }

    const record = {
      business_id: req.business.id,
      customer_name: customerName,
      customer_phone: customerPhone ? toE164(customerPhone) : null,
      customer_email: customerEmail || null,
      service_ids: [match?.name || service],
      appointment_date: date,
      appointment_time: time + ':00',
      duration_minutes: duration,
      special_requests: notes || null,
      preferred_barber: teamMember || null,
      source: 'manual',
      booked_by: bookedBy,
      status: 'confirmed',
      deposit_status: 'none',
    };
    if (customerPhone) {
      const returning = await isReturningCustomer(req.business, { name: customerName, phone: customerPhone });
      if (returning !== null) record.is_new_customer = !returning;
    }

    let { data: booking, error } = await supabase.from('bookings').insert(record).select().single();
    if (error && /booked_by/.test(error.message || '')) {
      // Column not added yet (scripts/migrations/add-booked-by.sql): save without the name
      console.warn('bookings.booked_by missing — run scripts/migrations/add-booked-by.sql');
      const { booked_by, ...withoutName } = record;
      ({ data: booking, error } = await supabase.from('bookings').insert(withoutName).select().single());
    }
    if (error) throw error;

    // Add the customer to the client list (never blocks the booking)
    if (booking.customer_phone) await ensureClient(req.business.id, { name: booking.customer_name, phone: booking.customer_phone });

    // Calendar event + optional confirmation text; no owner email (they made it)
    (async () => {
      try {
        await createCalendarEvent(req.business, booking);
        if (b.textCustomer && booking.customer_phone) {
          const sent = await sendCustomerSMS(req.business, booking);
          if (sent) await supabase.from('bookings').update({ sms_sent: true }).eq('id', booking.id);
          await maybeScheduleReminder(req.business, booking);
        }
      } catch (e) {
        console.error('Manual booking follow-up error:', e.message);
      }
    })();

    res.status(201).json({ booking });
  } catch (err) {
    console.error('POST /api/bookings error:', err.message);
    res.status(500).json({ error: 'Couldn’t save the booking. Please try again.' });
  }
});

// ── Analytics ─────────────────────────────────────────────────────────────────

// GET /api/analytics — compute booking analytics for the authenticated business
router.get('/api/analytics', async (req, res) => {
  try {
    // "Today" means today in the shop's time zone, not on the server (UTC).
    let now = DateTime.now().setZone(req.business.timezone || 'America/Toronto');
    if (!now.isValid) now = DateTime.now().setZone('America/Toronto');
    const todayStr = now.toISODate();
    const thisMonthStr = now.startOf('month').toISODate();
    const lastMonthStr = now.minus({ months: 1 }).startOf('month').toISODate();
    const endOfMonthStr = now.endOf('month').toISODate();
    const nextWeekStr = now.plus({ days: 7 }).toISODate();
    const eightWeeksAgoStr = now.minus({ weeks: 8 }).toISODate();
    const fourWeeksAheadStr = now.plus({ weeks: 4 }).toISODate();

    // Window: from the earlier of last month / 8 weeks ago, to the later of
    // month end / 4 weeks ahead (charts include upcoming bookings).
    const fetchFrom = eightWeeksAgoStr < lastMonthStr ? eightWeeksAgoStr : lastMonthStr;
    const fetchTo = [endOfMonthStr, fourWeeksAheadStr, nextWeekStr].sort().pop();

    // Fetch all bookings for the analysis window
    const { data: fetched, error } = await fetchAll(() => supabase
      .from('bookings')
      .select('*')
      .eq('business_id', req.business.id)
      .gte('appointment_date', fetchFrom)
      .lte('appointment_date', fetchTo)
      .order('appointment_date', { ascending: true }));

    if (error) throw error;

    // Price each booking from the shop's own service menu.
    const { data: services } = await supabase
      .from('services')
      .select('name, price')
      .eq('business_id', req.business.id);
    const PRICE_LOOKUP = {};
    (services || []).forEach(s => {
      const price = Number(s.price);
      if (s.name && Number.isFinite(price)) PRICE_LOOKUP[s.name.toLowerCase().trim()] = price;
    });
    const knownPrices = Object.values(PRICE_LOOKUP);
    const fallbackPrice = knownPrices.length
      ? Math.round(knownPrices.reduce((a, b) => a + b, 0) / knownPrices.length)
      : 35;

    // Partition bookings
    // Only real bookings: not cancelled, and with a date (old empty tool-call records had none)
    const isCounted = b => b.appointment_date && b.customer_name && !['cancelled', 'canceled'].includes(String(b.status || '').toLowerCase());
    const bookings = (fetched || []).filter(isCounted);

    // Walk-ins count too (dated by when they checked in, in the shop's time zone).
    // No-shows and entries removed by mistake are left out. If the walk-in table
    // can't be read, the dashboard still shows the bookings.
    const tz = now.zoneName;
    const { data: walkIns, error: walkInError } = await supabase
      .from('walk_in_queue')
      .select('*')
      .eq('business_id', req.business.id)
      .gte('created_at', DateTime.fromISO(fetchFrom, { zone: tz }).startOf('day').toUTC().toISO())
      .lte('created_at', DateTime.fromISO(fetchTo, { zone: tz }).endOf('day').toUTC().toISO());
    if (walkInError) console.error('GET /api/analytics walk-ins error:', walkInError.message);
    (walkIns || [])
      .filter(w => w.created_at && !['no_show', 'removed'].includes(String(w.status || '').toLowerCase()))
      .forEach(w => {
        const at = DateTime.fromISO(w.served_at || w.created_at, { zone: 'utc' }).setZone(tz);
        if (!at.isValid) return;
        bookings.push({
          id: `walkin-${w.id}`,
          source: 'walk_in',
          customer_name: w.customer_name || 'Walk-in',
          customer_phone: w.customer_phone || null,
          appointment_date: DateTime.fromISO(w.created_at, { zone: 'utc' }).setZone(tz).toISODate(),
          appointment_time: at.toFormat('HH:mm:ss'),
          service_ids: w.service ? [w.service] : [],
          preferred_barber: w.preferred_barber || null,
          status: 'walk-in',
        });
      });

    // "This month" = everything booked in the calendar month, including upcoming appointments
    const thisMonthBookings = bookings.filter(b => b.appointment_date >= thisMonthStr && b.appointment_date <= endOfMonthStr);
    const lastMonthBookings = bookings.filter(b => b.appointment_date >= lastMonthStr && b.appointment_date < thisMonthStr);
    const todayBookings = bookings.filter(b => b.appointment_date === todayStr);
    const upcomingBookings = bookings.filter(b => b.appointment_date > todayStr && b.appointment_date <= nextWeekStr);
    // Charts: last 8 weeks plus everything booked for the next 4 weeks
    const recentBookings = bookings.filter(b => b.appointment_date >= eightWeeksAgoStr && b.appointment_date <= fourWeeksAheadStr);

    // Revenue estimate this month: sum of each booked service's price
    // No-shows didn't pay, so they don't count (they still count as bookings)
    const isNoShow = b => ['no-show', 'no_show', 'noshow'].includes(String(b.status || '').toLowerCase());
    const revenueEstimateThisMonth = thisMonthBookings.reduce((sum, b) => {
      if (isNoShow(b)) return sum;
      const raw = b.service_ids;
      const names = (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
      if (!names.length) return sum + fallbackPrice;
      return sum + names.reduce((s, name) => s + (PRICE_LOOKUP[String(name).toLowerCase().trim()] ?? fallbackPrice), 0);
    }, 0);

    // Busiest days of week
    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayCounts = {};
    recentBookings.forEach(b => {
      const day = DAY_NAMES[new Date(b.appointment_date + 'T12:00:00').getDay()];
      dayCounts[day] = (dayCounts[day] || 0) + 1;
    });
    const busiestDays = Object.entries(dayCounts)
      .map(([day, count]) => ({ day, count }))
      .sort((a, b) => b.count - a.count);

    // Popular services
    const serviceCounts = {};
    recentBookings.forEach(b => {
      (b.service_ids || []).filter(Boolean).forEach(name => {
        serviceCounts[name] = (serviceCounts[name] || 0) + 1;
      });
    });
    const popularServices = Object.entries(serviceCounts)
      .map(([service, count]) => ({ service, count }))
      .sort((a, b) => b.count - a.count);

    // Peak hours
    const hourCounts = {};
    recentBookings.forEach(b => {
      if (b.appointment_time) {
        const hour = parseInt(b.appointment_time.split(':')[0]);
        hourCounts[hour] = (hourCounts[hour] || 0) + 1;
      }
    });
    const peakHours = Object.entries(hourCounts)
      .map(([hour, count]) => ({ hour: parseInt(hour), count }))
      .sort((a, b) => a.hour - b.hour);

    // Bookings by week (last 8 weeks)
    const weekCounts = {};
    recentBookings.forEach(b => {
      const date = new Date(b.appointment_date + 'T12:00:00');
      const weekStart = new Date(date);
      weekStart.setDate(date.getDate() - date.getDay()); // Sunday
      const weekKey = weekStart.toISOString().split('T')[0];
      weekCounts[weekKey] = (weekCounts[weekKey] || 0) + 1;
    });
    const bookingsByWeek = Object.entries(weekCounts)
      .map(([week, count]) => ({ week, count }))
      .sort((a, b) => a.week.localeCompare(b.week));

    res.json({
      totalBookingsThisMonth: thisMonthBookings.length,
      totalBookingsLastMonth: lastMonthBookings.length,
      todayBookings,
      upcomingBookings,
      revenueEstimateThisMonth,
      busiestDays,
      popularServices,
      peakHours,
      bookingsByWeek
    });
  } catch (err) {
    console.error('GET /api/analytics error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Services ──────────────────────────────────────────────────────────────────

// GET /api/services
router.get('/api/services', async (req, res) => {
  try {
    const { data: services, error } = await supabase
      .from('services')
      .select('*')
      .eq('business_id', req.business.id)
      .order('name', { ascending: true });

    if (error) throw error;
    res.json({ services: sortServices(services || []) });
  } catch (err) {
    console.error('GET /api/services error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/services
router.post('/api/services', async (req, res) => {
  const { name, price, duration_minutes, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Service name is required.' });

  try {
    // New services go to the end of the menu
    const { data: last } = await supabase
      .from('services')
      .select('sort_order')
      .eq('business_id', req.business.id)
      .not('sort_order', 'is', null)
      .order('sort_order', { ascending: false })
      .limit(1);
    const sort_order = last && last[0] ? last[0].sort_order + 1 : null;

    const { data: service, error } = await supabase
      .from('services')
      .insert({
        business_id: req.business.id, name, price, duration_minutes, description,
        category: cleanLabel(req.body.category), subcategory: cleanLabel(req.body.subcategory), sort_order,
        staff_roles: cleanList(req.body.staff_roles), staff_members: cleanList(req.body.staff_members),
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ service });
    syncAiPromptLater(req.business.id, 'service added');
  } catch (err) {
    console.error('POST /api/services error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/services/replace — must be defined BEFORE /:id to avoid Express matching 'replace' as :id
router.put('/api/services/replace', async (req, res) => {
  const { services } = req.body;
  if (!Array.isArray(services)) {
    return res.status(400).json({ error: 'services must be an array.' });
  }

  try {
    // Step 1: Delete ALL existing services for this business
    const { error: deleteError } = await supabase
      .from('services')
      .delete()
      .eq('business_id', req.business.id);

    if (deleteError) throw deleteError;

    // Step 2: Build insert payload — strip id/business_id/created_at so Supabase generates fresh IDs
    const toInsert = services
      .map((s, i) => ({
        business_id:      req.business.id,
        name:             s.name,
        price:            s.price,
        duration_minutes: s.duration_minutes,
        description:      s.description || null,
        category:         cleanLabel(s.category),
        subcategory:      cleanLabel(s.subcategory),
        sort_order:       Number.isFinite(s.sort_order) ? s.sort_order : i + 1,
        staff_roles:      cleanList(s.staff_roles),
        staff_members:    cleanList(s.staff_members),
      }))
      .filter(s => s.name && s.name.trim());

    // Step 3: Insert (only if there's something to insert)
    let inserted = [];
    if (toInsert.length > 0) {
      const { data, error: insertError } = await supabase
        .from('services')
        .insert(toInsert)
        .select();
      if (insertError) throw insertError;
      inserted = data || [];
    }

    res.json({ success: true, count: inserted.length, services: inserted });
    syncAiPromptLater(req.business.id, 'menu replaced');
  } catch (err) {
    console.error('PUT /api/services/replace error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/services/:id
router.put('/api/services/:id', async (req, res) => {
  try {
    // Verify ownership
    const { data: existing, error: fetchError } = await supabase
      .from('services')
      .select('id, business_id')
      .eq('id', req.params.id)
      .single();

    if (fetchError || !existing || existing.business_id !== req.business.id) {
      return res.status(404).json({ error: 'Service not found.' });
    }

    const allowed = ['name', 'price', 'duration_minutes', 'description'];
    const updates = {};
    allowed.forEach(f => { if (req.body[f] !== undefined) updates[f] = req.body[f]; });
    ['category', 'subcategory'].forEach(f => { if (req.body[f] !== undefined) updates[f] = cleanLabel(req.body[f]); });
    ['staff_roles', 'staff_members'].forEach(f => { if (req.body[f] !== undefined) updates[f] = cleanList(req.body[f]); });
    if (req.body.sort_order !== undefined) {
      const n = parseInt(req.body.sort_order, 10);
      updates.sort_order = Number.isFinite(n) ? n : null;
    }

    const { data: service, error } = await supabase
      .from('services')
      .update(updates)
      .eq('id', req.params.id)
      .select()
      .single();

    if (error) throw error;
    res.json({ service });
    syncAiPromptLater(req.business.id, 'service edited');
  } catch (err) {
    console.error('PUT /api/services/:id error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/services/:id
router.delete('/api/services/:id', async (req, res) => {
  try {
    const { data: existing, error: fetchError } = await supabase
      .from('services')
      .select('id, business_id')
      .eq('id', req.params.id)
      .single();

    if (fetchError || !existing || existing.business_id !== req.business.id) {
      return res.status(404).json({ error: 'Service not found.' });
    }

    const { error } = await supabase.from('services').delete().eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
    syncAiPromptLater(req.business.id, 'service deleted');
  } catch (err) {
    console.error('DELETE /api/services/:id error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/services/replace — delete all existing services and insert new list atomically


// POST /api/onboarding/complete — the setup wizard has saved the shop and the menu;
// update the AI receptionist from them now (owner only: not in STAFF_ROUTES).
router.post('/api/onboarding/complete', async (req, res) => {
  try {
    const updated = await syncAiPrompt(req.business.id);
    console.log(`✅ Onboarding complete for ${req.business.name || req.business.id}: receptionist ${updated ? 'updated' : 'not updated (no assistant)'}`);
    res.json({ success: true, receptionistUpdated: updated });
  } catch (err) {
    console.error('POST /api/onboarding/complete error:', err.message);
    res.status(502).json({ error: 'Your details are saved, but the AI receptionist could not be updated just now.' });
  }
});

// ── Clients ───────────────────────────────────────────────────────────────────

// GET /api/clients — list all clients with computed stats
router.get('/api/clients', async (req, res) => {
  try {
    const [{ data: clients, error: cErr }, { data: bookings, error: bErr }] = await Promise.all([
      supabase.from('clients').select('*').eq('business_id', req.business.id).order('name'),
      fetchAll(() => supabase.from('bookings')
        .select('customer_name, customer_phone, appointment_date, service_ids, preferred_barber, status')
        .eq('business_id', req.business.id))
    ]);

    if (cErr) throw cErr;
    if (bErr) throw bErr;

    // Per client, not per phone: people can share a phone (matched by name then)
    const stats = statsByClient(clients || [], bookings || [], shopToday(req.business));

    const enriched = (clients || []).map(c => ({
      ...c,
      ...(stats[c.id] || { visit_count: 0, last_visit: null, preferred_service: null, preferred_barber: null })
    }));

    res.json({ clients: enriched });
  } catch (err) {
    console.error('GET /api/clients error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/clients — manually create a client
router.post('/api/clients', async (req, res) => {
  const { name, phone, notes, tags } = req.body;
  if (!name || !phone) {
    return res.status(400).json({ error: 'name and phone are required.' });
  }
  if (tags !== undefined && !Array.isArray(tags)) {
    return res.status(400).json({ error: 'tags must be an array of strings.' });
  }

  try {
    // Same phone is fine for different people; same phone AND name is a duplicate
    const { data: samePhone } = await supabase
      .from('clients')
      .select('id, name')
      .eq('business_id', req.business.id)
      .in('phone', phoneVariants(phone));
    const dupe = (samePhone || []).find(c => sameName(c.name, name));
    if (dupe) {
      return res.status(409).json({ error: `${dupe.name} is already a client with this phone number.` });
    }

    const { data: client, error } = await supabase
      .from('clients')
      .insert({ business_id: req.business.id, name, phone: toE164(phone), notes: notes || null, tags: tags || [] })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: 'This client already exists with this phone number.' });
      }
      throw error;
    }

    res.status(201).json({ client });
  } catch (err) {
    console.error('POST /api/clients error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/clients/:id — single client with stats + booking history
router.get('/api/clients/:id', async (req, res) => {
  try {
    const { data: client, error: cErr } = await supabase
      .from('clients')
      .select('*')
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .single();

    if (cErr || !client) return res.status(404).json({ error: 'Client not found.' });

    const [{ data: phoneBookings, error: bErr }, { data: samePhone }] = await Promise.all([
      supabase
        .from('bookings')
        .select('*')
        .eq('business_id', req.business.id)
        .in('customer_phone', phoneVariants(client.phone))
        .order('appointment_date', { ascending: false })
        .order('appointment_time', { ascending: false }),
      supabase.from('clients').select('id, name, phone, created_at').eq('business_id', req.business.id).in('phone', phoneVariants(client.phone)),
    ]);

    if (bErr) throw bErr;

    // Only this client's bookings when others share the phone
    const people = (samePhone && samePhone.length) ? samePhone : [client];
    const bookings = bookingsByClient(people, phoneBookings || []).get(client.id) || [];
    const stats = statsByClient(people, phoneBookings || [], shopToday(req.business));
    const enriched = { ...client, ...(stats[client.id] || { visit_count: 0, last_visit: null, preferred_service: null, preferred_barber: null }) };

    res.json({ client: enriched, bookings });
  } catch (err) {
    console.error('GET /api/clients/:id error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/clients/:id — update name, notes, tags (phone is not updatable)
router.put('/api/clients/:id', async (req, res) => {
  if (req.body.phone !== undefined) {
    return res.status(400).json({ error: 'Phone number cannot be changed. Delete and re-add this client to change their number.' });
  }

  const allowed = ['name', 'notes', 'tags'];
  const updates = { updated_at: new Date().toISOString() };
  allowed.forEach(f => { if (req.body[f] !== undefined) updates[f] = req.body[f]; });

  if (Object.keys(updates).length === 1) {
    return res.status(400).json({ error: 'No valid fields to update.' });
  }

  try {
    const { data: client, error } = await supabase
      .from('clients')
      .update(updates)
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .select()
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ error: 'Client not found.' });
      }
      throw error;
    }
    if (!client) return res.status(404).json({ error: 'Client not found.' });
    res.json({ client });
  } catch (err) {
    console.error('PUT /api/clients/:id error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/clients/:id — delete client only (bookings preserved)
router.delete('/api/clients/:id', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('clients')
      .delete()
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .select()
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ error: 'Client not found.' });
      }
      throw error;
    }
    if (!data) return res.status(404).json({ error: 'Client not found.' });
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/clients/:id error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Billing ───────────────────────────────────────────────────────────────────

// GET /api/billing — subscription info from Stripe
router.get('/api/billing', async (req, res) => {
  const { stripe_subscription_id, subscription_status, trial_ends_at, plan } = req.business;
  const PLAN_PRICES = { solo: 39, starter: 99, pro: 199 };
  const planAmount = PLAN_PRICES[plan] || 39;

  if (!stripe_subscription_id) {
    return res.json({
      subscription_status: subscription_status || 'inactive',
      trial_end: trial_ends_at ? Math.floor(new Date(trial_ends_at).getTime() / 1000) : null,
      current_period_end: null,
      amount: planAmount,
      currency: 'CAD',
      cancel_at_period_end: false
    });
  }

  try {
    const sub = await stripe.subscriptions.retrieve(stripe_subscription_id, {
      expand: ['items.data.price']
    });
    const unitAmount = sub.items?.data?.[0]?.price?.unit_amount;
    const amount = unitAmount != null ? unitAmount / 100 : null;
    res.json({
      subscription_status: subscription_status,
      trial_end: sub.trial_end || null,
      current_period_end: sub.current_period_end || null,
      amount,
      currency: 'CAD',
      cancel_at_period_end: sub.cancel_at_period_end
    });
  } catch (err) {
    console.error('GET /api/billing error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/billing/change-plan { plan } — upgrade or downgrade the existing subscription
router.post('/api/billing/change-plan', async (req, res) => {
  const { plan } = req.body || {};
  const { stripe_subscription_id, subscription_status } = req.business;
  const current = req.business.plan || 'solo';

  if (!PLANS.includes(plan)) {
    return res.status(400).json({ error: 'Choose Solo, Starter or Pro.' });
  }
  if (plan === current) {
    return res.status(400).json({ error: "You're already on this plan." });
  }
  if (!stripe_subscription_id || ['cancelled', 'canceled'].includes(subscription_status)) {
    return res.status(400).json({ error: 'There is no active subscription to change. Email hello@bimblyai.com and we will get you set up.' });
  }

  try {
    const sub = await changeSubscriptionPlan(stripe_subscription_id, plan);
    const { error } = await supabase
      .from('businesses')
      .update({ plan })
      .eq('id', req.business.id);
    if (error) throw error;

    const unitAmount = sub.items?.data?.[0]?.price?.unit_amount;
    res.json({
      success: true,
      plan,
      amount: unitAmount != null ? unitAmount / 100 : null,
      cancel_at_period_end: !!sub.cancel_at_period_end,
    });
  } catch (err) {
    console.error('POST /api/billing/change-plan error:', err.message);
    res.status(500).json({ error: 'We could not change your plan. Please try again or email hello@bimblyai.com.' });
  }
});

// POST /api/billing/cancel — cancel at period end
router.post('/api/billing/cancel', async (req, res) => {
  const { stripe_subscription_id } = req.business;

  if (!stripe_subscription_id) {
    return res.status(400).json({ error: 'No active subscription found.' });
  }

  try {
    await cancelSubscription(stripe_subscription_id);

    await supabase
      .from('businesses')
      .update({ subscription_status: 'cancelling' })
      .eq('id', req.business.id);

    res.json({ success: true, message: 'Subscription will cancel at the end of the current billing period.' });
  } catch (err) {
    console.error('POST /api/billing/cancel error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Booking Page Slug ─────────────────────────────────────────────────────────

// PUT /api/business/slug — update the booking page slug
router.put('/api/business/slug', async (req, res) => {
  const { slug } = req.body;
  if (!slug) return res.status(400).json({ error: 'Slug is required.' });
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return res.status(400).json({ error: 'Invalid slug format. Use lowercase letters, numbers, and hyphens only.' });
  }
  if (RESERVED.has(slug)) return res.status(400).json({ error: 'That link name is reserved. Please choose another.' });
  try {
    const { data: existing } = await supabase
      .from('businesses')
      .select('id')
      .eq('booking_slug', slug)
      .neq('id', req.business.id)
      .maybeSingle();

    if (existing) return res.status(409).json({ error: 'Slug already taken. Please choose another.' });

    const { data: business, error } = await supabase
      .from('businesses')
      .update({ booking_slug: slug })
      .eq('id', req.business.id)
      .select('id, booking_slug')
      .single();

    if (error) throw error;
    res.json({ business });
  } catch (err) {
    console.error('PUT /api/business/slug error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

// ── Call Recording Toggle ─────────────────────────────────────────────────────

// PUT /api/business/recording — toggle call recording on/off
router.put('/api/business/recording', async (req, res) => {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean.' });
  }

  try {
    // 1. Get business to find vapi_assistant_id
    const { data: business, error: fetchError } = await supabase
      .from('businesses')
      .select('id, vapi_assistant_id')
      .eq('id', req.business.id)
      .single();

    if (fetchError) throw fetchError;

    // 2. Update Supabase
    const { error: updateError } = await supabase
      .from('businesses')
      .update({ call_recording_enabled: enabled })
      .eq('id', req.business.id);

    if (updateError) throw updateError;

    // 3. Update Vapi assistant if we have an assistant ID
    if (business.vapi_assistant_id) {
      const vapiRes = await fetch(`https://api.vapi.ai/assistant/${business.vapi_assistant_id}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${process.env.VAPI_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          artifactPlan: {
            recordingEnabled: enabled
          }
        })
      });

      if (!vapiRes.ok) {
        const vapiErr = await vapiRes.text();
        console.error('Vapi update error:', vapiErr);
        return res.status(500).json({ error: 'Vapi update failed: ' + vapiErr });
      }
    }

    res.json({ success: true, call_recording_enabled: enabled });
  } catch (err) {
    console.error('PUT /api/business/recording error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── No-Show Deposits ──────────────────────────────────────────────────────────
// POST /api/bookings/:id/cancel { textCustomer } — the shop cancels a booking.
// Frees the time (cancelled bookings don't count for availability), skips its
// reminder, removes the Google Calendar event and can text the customer.
router.post('/api/bookings/:id/cancel', async (req, res) => {
  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .single();
    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });
    if (['cancelled', 'canceled'].includes(String(booking.status || '').toLowerCase())) {
      return res.status(409).json({ error: 'This booking is already cancelled.' });
    }

    const updates = { status: 'cancelled', cancelled_at: new Date().toISOString() };
    let { data: updated, error: upErr } = await supabase.from('bookings').update(updates).eq('id', booking.id).select().single();
    if (upErr && /cancelled_at/.test(upErr.message || '')) { // migration not applied yet
      ({ data: updated, error: upErr } = await supabase.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id).select().single());
    }
    if (upErr) throw upErr;

    const { data: business } = await supabase
      .from('businesses')
      .select('id, name, twilio_phone, google_access_token, google_refresh_token')
      .eq('id', req.business.id)
      .single();
    const calendarRemoved = booking.google_calendar_event_id && business
      ? await deleteCalendarEvent(business, booking.google_calendar_event_id) : false;
    const texted = req.body && req.body.textCustomer && business ? await sendCancellationSMS(business, booking) : false;

    console.log(`🚫 Booking ${booking.id} cancelled from the dashboard${texted ? ' (customer texted)' : ''}`);
    res.json({ booking: updated, texted, calendarRemoved });
  } catch (err) {
    console.error('POST /api/bookings/:id/cancel error:', err.message);
    res.status(500).json({ error: 'We could not cancel this booking. Please try again.' });
  }
});

// POST /api/bookings/:id/status { status } — the shop sets how a booking went:
// 'completed' or 'no-show', or 'confirmed' to undo either. 'confirmed' on a
// cancelled booking restores it, if the time is still free (or already past).
// No-shows don't count toward estimated revenue. Charging a deposit is separate (/no-show).
const OUTCOMES = ['completed', 'no-show', 'confirmed'];
router.post('/api/bookings/:id/status', async (req, res) => {
  const status = String((req.body && req.body.status) || '').toLowerCase();
  if (!OUTCOMES.includes(status)) return res.status(400).json({ error: 'Status must be completed, no-show or confirmed.' });
  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .single();
    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });

    const wasCancelled = ['cancelled', 'canceled'].includes(String(booking.status || '').toLowerCase());
    if (wasCancelled && status !== 'confirmed') {
      return res.status(409).json({ error: 'This booking was cancelled. Restore it first.' });
    }

    if (wasCancelled) {
      // Restoring: only if nobody has taken the time since (past appointments: just restore)
      const tz = req.business.timezone || 'America/Toronto';
      const start = DateTime.fromISO(`${booking.appointment_date}T${String(booking.appointment_time || '00:00').slice(0, 5)}`, { zone: tz });
      if (start.isValid && start > DateTime.now().setZone(tz)) {
        try {
          const slot = await availability.checkSlot(req.business, {
            date: booking.appointment_date,
            time: String(booking.appointment_time).slice(0, 5),
            service: booking.service_ids,
            durationMinutes: parseInt(booking.duration_minutes, 10) || undefined,
            teamMember: booking.preferred_barber || undefined,
          });
          if (!slot.available) {
            return res.status(409).json({ error: `That time has been booked since${booking.preferred_barber ? ` with ${booking.preferred_barber}` : ''}, so this booking can't be restored. Add a new booking instead.` });
          }
        } catch (checkErr) {
          console.warn('⚠️  Restore availability check failed, restoring anyway:', checkErr.message);
        }
      }
    }

    const updates = wasCancelled ? { status, cancelled_at: null } : { status };
    const { data: updated, error: upErr } = await supabase.from('bookings').update(updates).eq('id', booking.id).select().single();
    if (upErr) throw upErr;

    if (wasCancelled) {
      // Put it back on the shop's Google Calendar (its event was removed on cancel)
      const { data: business } = await supabase.from('businesses').select('*').eq('id', req.business.id).single();
      if (business && business.google_access_token) Promise.resolve().then(() => createCalendarEvent(business, updated)).catch(() => {});
      console.log(`↩️  Booking ${booking.id} restored from cancelled`);
    }
    res.json({ booking: updated });
  } catch (err) {
    console.error('POST /api/bookings/:id/status error:', err.message);
    res.status(500).json({ error: 'We could not update this booking. Please try again.' });
  }
});

// ── Assign / reassign a booking's team member ────────────────────────────────
const isCancelledStatus = s => ['cancelled', 'canceled'].includes(String(s || '').toLowerCase());
async function ownBooking(req) {
  const { data, error } = await supabase.from('bookings').select('*')
    .eq('id', req.params.id).eq('business_id', req.business.id).single();
  return error ? null : data;
}
const conflictText = (name, c) => {
  if (!c) return '';
  if (c.type === 'booking') return `${name} already has ${c.name || 'a booking'} at ${DateTime.fromFormat(c.start, 'HH:mm').toFormat('h:mm a')}.`;
  if (c.type === 'blocked') return `${name} has blocked time then${c.note ? ` (${c.note})` : ''}.`;
  return `${name} is busy on their Google Calendar then.`;
};
// Same, for a line under the person's name in a list
const conflictShort = c => {
  if (!c) return '';
  if (c.type === 'booking') return `Has ${c.name || 'a booking'} at ${DateTime.fromFormat(c.start, 'HH:mm').toFormat('h:mm a')}`;
  if (c.type === 'blocked') return `Blocked time${c.note ? ` (${c.note})` : ''}`;
  return 'Busy on Google Calendar';
};

// GET /api/bookings/:id/assign-options: each team member, whether they do the
// service and whether they're free at the booking's time
router.get('/api/bookings/:id/assign-options', async (req, res) => {
  try {
    const booking = await ownBooking(req);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    const { members } = await availability.assignOptions(req.business, booking);
    res.json({ members: members.map(m => ({ ...m, conflictText: conflictText(m.name, m.conflict), conflictShort: conflictShort(m.conflict) })) });
  } catch (err) {
    console.error('GET /api/bookings/:id/assign-options error:', err.message);
    res.status(500).json({ error: 'We could not load the team. Please try again.' });
  }
});

// POST /api/bookings/:id/assign { teamMember, force } — give the booking to a team
// member (also for "no preference" bookings). Someone busy or who doesn't do the
// service → 409 { reason } unless force. Updates the Google Calendar event.
router.post('/api/bookings/:id/assign', async (req, res) => {
  const wanted = String((req.body && req.body.teamMember) || '').trim();
  if (!wanted) return res.status(400).json({ error: 'Pick a team member.' });
  try {
    const booking = await ownBooking(req);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (isCancelledStatus(booking.status)) return res.status(409).json({ error: 'This booking was cancelled. Restore it first.' });

    const { members } = await availability.assignOptions(req.business, booking);
    const member = members.find(m => m.name.toLowerCase() === wanted.toLowerCase());
    if (!member) return res.status(400).json({ error: 'Pick a team member from your team.' });
    if (member.current) return res.status(400).json({ error: `This booking is already with ${member.name}.` });
    if (!req.body.force) {
      if (!member.canDo) return res.status(409).json({ reason: 'member_not_eligible', error: `${member.name} doesn't do this service (Settings → Services).` });
      if (member.conflict) return res.status(409).json({ reason: 'member_busy', error: conflictText(member.name, member.conflict) });
    }

    const { data: updated, error: upErr } = await supabase.from('bookings')
      .update({ preferred_barber: member.name }).eq('id', booking.id).select().single();
    if (upErr) throw upErr;

    // Calendar event shows the new team member (never blocks the change)
    Promise.resolve().then(async () => {
      const { data: business } = await supabase.from('businesses').select('*').eq('id', req.business.id).single();
      if (business && business.google_access_token) await updateCalendarEvent(business, updated);
    }).catch(() => {});

    console.log(`👤 Booking ${booking.id}: ${booking.preferred_barber || 'no preference'} → ${member.name}${req.body.force ? ' (forced)' : ''}`);
    res.json({ booking: updated, from: booking.preferred_barber || null });
  } catch (err) {
    console.error('POST /api/bookings/:id/assign error:', err.message);
    res.status(500).json({ error: 'We could not change the team member. Please try again.' });
  }
});

// ── Edit a booking: time, length, services, team member, notes ───────────────
// PUT /api/bookings/:id { services: [names], date, time, durationMinutes, teamMember
// ('' = anyone), notes, textCustomer, force }. The owner or a team member can make a
// booking longer, move it, or add a service after talking to the customer.
// A clash (another booking for that team member, blocked time, outside hours)
// → 409 { reason, error } unless force: overlaps the SHOP makes are allowed.
// The AI never books into them: availability reads each booking's duration_minutes.
const MAX_EDIT_MINUTES = 12 * 60;
const isSamplePhone = p => /^\+1\d{3}55501\d{2}$/.test(String(p || '')); // demo shop's fictional numbers
const editClashText = (reason, conflict, member) => {
  if (conflict) return conflictText(member, conflict);
  if (reason === 'member_busy' && member) return `${member} is busy then.`;
  if (reason === 'busy') return 'Everyone who does this service is already booked then.';
  return SLOT_REASONS[reason] || 'That time isn’t free.';
};

router.put('/api/bookings/:id', async (req, res) => {
  const b = req.body || {};
  const str = v => (typeof v === 'string' ? v.trim() : '');
  const date = str(b.date);
  const time = str(b.time).slice(0, 5);
  const duration = parseInt(b.durationMinutes, 10);
  const teamMember = str(b.teamMember);
  const notes = str(b.notes);
  const menuNames = await availability.loadServiceNames(req.business.id);
  const services = [...new Set(splitServiceNames(Array.isArray(b.services) ? b.services : [], menuNames).map(x => x.slice(0, 100)))];

  if (!services.length) return res.status(400).json({ error: 'Pick at least one service.' });
  if (services.length > 10) return res.status(400).json({ error: 'A booking can have up to 10 services.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !DateTime.fromISO(date).isValid) return res.status(400).json({ error: 'Pick a date.' });
  if (!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'Pick a time.' });
  if (!Number.isFinite(duration) || duration < 5 || duration > MAX_EDIT_MINUTES) return res.status(400).json({ error: 'Length must be between 5 minutes and 12 hours.' });
  const startMinutes = parseInt(time.slice(0, 2), 10) * 60 + parseInt(time.slice(3), 10);
  if (startMinutes >= 24 * 60 || startMinutes + duration > 24 * 60) return res.status(400).json({ error: 'The appointment has to end by midnight.' });
  if (notes.length > 500) return res.status(400).json({ error: 'Notes can be up to 500 characters.' });

  const members = normalizeTeamMembers(req.business.team_members || req.business.barbers).map(m => m.name).filter(Boolean);
  const member = teamMember ? members.find(m => m.toLowerCase() === teamMember.toLowerCase()) : '';
  if (teamMember && members.length && !member) return res.status(400).json({ error: 'Pick a team member from your team.' });

  try {
    const booking = await ownBooking(req);
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    if (isCancelledStatus(booking.status)) return res.status(409).json({ error: 'This booking was cancelled. Restore it first.' });

    const oldTime = String(booking.appointment_time || '').slice(0, 5);
    const timeChanged = booking.appointment_date !== date || oldTime !== time;
    const newMember = member || (members.length ? null : teamMember || null);

    if (!b.force) {
      try {
        const check = await availability.checkEdit(req.business, booking.id, {
          date, time, duration, service: services, teamMember: newMember || undefined, ignorePast: !timeChanged,
        });
        if (!check.available) {
          return res.status(409).json({ reason: check.reason, error: editClashText(check.reason, check.conflict, newMember) });
        }
      } catch (checkErr) {
        console.error('PUT /api/bookings/:id availability check failed, saving anyway:', checkErr.message);
      }
    }

    const updates = {
      service_ids: services,
      appointment_date: date,
      appointment_time: time + ':00',
      duration_minutes: duration,
      preferred_barber: newMember,
      special_requests: notes || null,
    };
    // New time → the reminder is due again for the new time (not for the demo's fictional numbers)
    if (timeChanged && booking.customer_phone && !isSamplePhone(booking.customer_phone)) updates.reminder_sent = false;

    const { data: updated, error: upErr } = await supabase.from('bookings').update(updates).eq('id', booking.id).select().single();
    if (upErr) throw upErr;

    const wantText = !!b.textCustomer && !!updated.customer_phone && !isSamplePhone(updated.customer_phone);
    const { data: business } = await supabase.from('businesses').select('*').eq('id', req.business.id).single();
    const texted = wantText && business ? await sendRescheduleSMS(business, updated) : false;

    // Google event moves too; a reminder goes out now if the new time is under 24h away
    Promise.resolve().then(async () => {
      if (business && business.google_access_token) await updateCalendarEvent(business, updated);
      if (business && updates.reminder_sent === false) await maybeScheduleReminder(business, updated);
    }).catch(e => console.error('Booking edit follow-up error:', e.message));

    const by = req.staff ? req.staff.name : 'owner';
    console.log(`✏️  Booking ${booking.id} edited by ${by}: ${booking.appointment_date} ${oldTime} ${booking.duration_minutes || '?'}m → ${date} ${time} ${duration}m${b.force ? ' (forced)' : ''}${texted ? ' (customer texted)' : ''}`);
    res.json({ booking: updated, texted, timeChanged });
  } catch (err) {
    console.error('PUT /api/bookings/:id error:', err.message);
    res.status(500).json({ error: 'We could not save the changes. Please try again.' });
  }
});

router.post('/api/bookings/:id/no-show', async (req, res) => {
  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .single();
    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });
    if (booking.deposit_status !== 'secured') {
      return res.status(400).json({ error: 'Booking does not have a secured deposit.' });
    }
    const { data: business } = await supabase
      .from('businesses')
      .select('*')
      .eq('id', req.business.id)
      .single();
    if (!booking.stripe_account_id) {
      return res.status(400).json({ error: "This deposit was saved before payments moved to the shop's Stripe account, so it can't be charged." });
    }
    await payments.chargeNoShow(business, booking);
    await supabase.from('bookings').update({ status: 'no-show' }).eq('id', booking.id);
    const { data: updated } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', booking.id)
      .single();
    res.json({ booking: updated });
  } catch (err) {
    console.error('POST /api/bookings/:id/no-show error:', err.message);
    const status = err.type === 'StripeCardError' ? 402 : 500;
    res.status(status).json({ error: err.message || 'Failed to charge no-show deposit.' });
  }
});

// ── Online payments (Stripe Connect; owner only) ─────────────────────────────
async function loadShop(id) {
  const { data } = await supabase.from('businesses').select('*').eq('id', id).single();
  return data;
}

router.get('/api/payments/status', async (req, res) => {
  try {
    const shop = await loadShop(req.business.id);
    if (!payments.paymentsAvailable(shop)) return res.json({ available: false });
    const before = payments.connectReady(shop);
    const { status, requirements } = await payments.refreshStatus(shop);
    const after = payments.connectReady({ ...shop, stripe_connect_status: status });
    // Deposits only apply once Stripe is ready, so the AI's deposit wording changes with it
    if (before !== after && shop.deposit_enabled) syncAiPromptLater(shop.id, 'payments status');
    res.json({
      available: true,
      test_mode: payments.modeFor(shop) === 'test',
      status, // null (not started) | pending | review | active
      requirements_due: requirements.length,
      online_payment: shop.online_payment || 'off',
      collect_sales_tax: shop.collect_sales_tax !== false,
      tax_rates: require('./salesTax').taxRates({ ...shop, collect_sales_tax: true }).map(require('./salesTax').rateLabel),
      province: shop.province || null,
    });
  } catch (err) {
    console.error('GET /api/payments/status error:', err.message);
    res.status(502).json({ error: 'Could not reach Stripe. Please try again.' });
  }
});

router.post('/api/payments/connect', async (req, res) => {
  try {
    res.json({ url: await payments.onboardingLink(await loadShop(req.business.id)) });
  } catch (err) {
    console.error('POST /api/payments/connect error:', err.message);
    res.status(err.status || 502).json({ error: err.status ? err.message : 'Could not start Stripe setup. Please try again.' });
  }
});

router.post('/api/payments/stripe-dashboard', async (req, res) => {
  try {
    res.json({ url: await payments.stripeDashboardLink(await loadShop(req.business.id)) });
  } catch (err) {
    console.error('POST /api/payments/stripe-dashboard error:', err.message);
    res.status(err.status || 502).json({ error: err.status ? err.message : 'Could not open Stripe. Please try again.' });
  }
});

router.post('/api/bookings/:id/refund', async (req, res) => {
  try {
    const { data: booking } = await supabase.from('bookings').select('*')
      .eq('id', req.params.id).eq('business_id', req.business.id).maybeSingle();
    if (!booking) return res.status(404).json({ error: 'Booking not found.' });
    await payments.refundBooking(await loadShop(req.business.id), booking);
    const { data: updated } = await supabase.from('bookings').select('*').eq('id', booking.id).single();
    res.json({ booking: updated });
  } catch (err) {
    console.error('POST /api/bookings/:id/refund error:', err.message);
    res.status(err.status || 502).json({ error: err.status ? err.message : (err.message || 'The refund did not go through.') });
  }
});

router.post('/api/bookings/:id/waive-deposit', async (req, res) => {
  try {
    const { data: booking, error } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .single();
    if (error || !booking) return res.status(404).json({ error: 'Booking not found.' });
    if (!['pending', 'secured'].includes(booking.deposit_status)) {
      return res.status(400).json({ error: 'Deposit cannot be waived in its current state.' });
    }
    await supabase.from('bookings').update({ deposit_status: 'waived' }).eq('id', booking.id);
    const { data: updated } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', booking.id)
      .single();
    res.json({ booking: updated });
  } catch (err) {
    console.error('POST /api/bookings/:id/waive-deposit error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Walk-in Queue ─────────────────────────────────────────────────────────────

// IMPORTANT: /api/queue/qr MUST be registered before /api/queue/:id/* routes
// to prevent Express from matching "qr" as an :id parameter.

// GET /api/queue/qr — generate QR code image pointing to the public walk-in form
router.get('/api/queue/qr', async (req, res) => {
  try {
    const url = customerUrl(`/q/${req.business.id}`);
    const qrBuffer = await QRCode.toBuffer(url, { width: 300, margin: 2 });
    res.set('Content-Type', 'image/png');
    res.send(qrBuffer);
  } catch (err) {
    console.error('GET /api/queue/qr error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/queue — fetch active queue for this business
router.get('/api/queue', async (req, res) => {
  try {
    const queue = await queueService.getActiveQueue(req.business.id);
    res.json({ queue });
  } catch (err) {
    console.error('GET /api/queue error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/queue/:id/notify — send "you're up" SMS
router.post('/api/queue/:id/notify', async (req, res) => {
  try {
    const entry = await queueService.notifyCustomer(
      req.params.id,
      req.business.id,
      req.business.name,
      req.business.twilio_phone
    );
    res.json({ entry });
  } catch (err) {
    console.error('POST /api/queue/:id/notify error:', err.message);
    res.status(400).json({ error: err.message });
  }
});

// POST /api/queue/:id/serve — mark as served
router.post('/api/queue/:id/serve', async (req, res) => {
  try {
    const { data: entry, error } = await supabase
      .from('walk_in_queue')
      .update({ status: 'served', served_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .select()
      .single();
    if (error) throw error;
    res.json({ entry });
  } catch (err) {
    console.error('POST /api/queue/:id/serve error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/queue/:id/no-show — mark as no_show
router.post('/api/queue/:id/no-show', async (req, res) => {
  try {
    const { data: entry, error } = await supabase
      .from('walk_in_queue')
      .update({ status: 'no_show' })
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .select()
      .single();
    if (error) throw error;
    res.json({ entry });
  } catch (err) {
    console.error('POST /api/queue/:id/no-show error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/queue/:id/remove — remove from queue (cancel/mistake)
router.post('/api/queue/:id/remove', async (req, res) => {
  try {
    const { data: entry, error } = await supabase
      .from('walk_in_queue')
      .update({ status: 'removed', removed_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('business_id', req.business.id)
      .select()
      .single();
    if (error) throw error;
    res.json({ entry });
  } catch (err) {
    console.error('POST /api/queue/:id/remove error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Password management ────────────────────────────────────────────────────────

// POST /api/auth/change-password — change password for authenticated user
router.post('/api/auth/change-password', async (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body;
  if (isLockedAccount(req.business.email)) {
    return res.status(403).json({ error: LOCKED_MESSAGE });
  }

  if (!currentPassword || !newPassword || !confirmPassword) {
    return res.status(400).json({ error: 'currentPassword, newPassword, and confirmPassword are required' });
  }

  if (newPassword !== confirmPassword) {
    return res.status(400).json({ error: 'New password and confirmation do not match' });
  }

  const pwErr = passwordError(newPassword);
  if (pwErr) {
    return res.status(400).json({ error: pwErr });
  }

  try {
    // Fetch the full business row (req.business from authMiddleware may not include password_hash)
    const { data: business, error } = await supabase
      .from('businesses')
      .select('id, email, password_hash')
      .eq('id', req.business.id)
      .single();

    if (error || !business) throw error || new Error('Business not found');

    if (!business.password_hash) {
      return res.status(400).json({ error: 'No password set — this account uses Google sign-in' });
    }

    const match = await bcrypt.compare(currentPassword, business.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    const { error: updateError } = await supabase
      .from('businesses')
      .update({ password_hash: hash })
      .eq('id', business.id);

    if (updateError) throw updateError;

    console.log(`🔑 Password changed for business ${business.id}`);
    return res.json({ message: 'Password updated successfully' });
  } catch (err) {
    console.error('POST /api/auth/change-password error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;