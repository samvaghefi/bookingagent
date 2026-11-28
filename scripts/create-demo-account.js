#!/usr/bin/env node
'use strict';

/**
 * Create (or refresh) the Framar Salon demo account: demo@bimblyai.com.
 *
 *   node scripts/create-demo-account.js --password '<password>'   # first run: creates everything
 *   node scripts/create-demo-account.js --reset-data               # new sample bookings/clients/walk-ins around the
 *                                                                  # shop's CURRENT hours and menu (keeps dashboard edits),
 *                                                                  # and sets categories on Framar's services
 *   node scripts/create-demo-account.js --categorize               # only set categories and who does each service
 *   node scripts/create-demo-account.js --reset-shop               # also reset details, hours, team and menu to Framar's
 *   node scripts/create-demo-account.js --no-phone                 # skip buying a phone number / AI
 *   node scripts/create-demo-account.js --password '<new>'         # change the demo password
 *
 * What it sets up:
 *   - Business "Framar Salon" (Hair Salon, Richmond Hill), Pro plan, active, no Stripe
 *   - Framar's real menu and prices from framarsalon.com (lengths are estimates)
 *   - Opening hours from the site, 6 made-up stylists
 *   - About 8 weeks of past and 2 weeks of upcoming sample bookings, clients, walk-ins
 *   - A 905 Twilio number + Vapi assistant so prospects can call the AI
 *
 * Sample customers use fictional 555-01xx numbers and are marked reminder_sent,
 * so no texts go out for them. Re-seeding only replaces rows with those numbers:
 * real bookings (test calls, booking page, dashboard) are never deleted. Safe to re-run: it never buys a second number.
 */

require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const { DateTime } = require('luxon');
const { provisionPhoneNumber } = require('../server/twilioProvisioningService');
const { createVapiAssistant, attachPhoneNumber, rebuildAndPatchVapiPrompt } = require('../server/vapiService');

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

const EMAIL = 'demo@bimblyai.com';
const TZ = 'America/Toronto';
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY);

// ── Shop details (framarsalon.com) ────────────────────────────────────────────
const SHOP = {
  name: 'Framar Salon',
  owner_name: 'Francesca Marino',
  email: EMAIL,
  billing_email: EMAIL,
  phone: '+19058811151',
  address: '8865 Yonge Street, Richmond Hill, Ontario L4C 6Z1',
  city: 'Richmond Hill',
  province: 'ON',
  business_type: 'Hair Salon',
  plan: 'pro',
  is_active: true,
  subscription_status: 'active',
  timezone: TZ,
  supported_languages: ['en'],
  ai_name: 'Sarah',
  queue_enabled: true,
  booking_slug: 'framar-salon',
  business_hours: {
    monday:    { open: '09:00', close: '16:00', closed: false },
    tuesday:   { open: '09:00', close: '17:00', closed: false },
    wednesday: { open: '09:00', close: '20:00', closed: false },
    thursday:  { open: '09:00', close: '18:00', closed: false },
    friday:    { open: '09:00', close: '18:00', closed: false },
    saturday:  { open: '09:00', close: '16:00', closed: false },
    sunday:    { open: '09:00', close: '16:00', closed: true },
  },
};

const TEAM = [
  { name: 'Daniela Moreno', role: 'Creative Director', calendarId: '' },
  { name: 'Marco Bellini',  role: 'Creative Director', calendarId: '' },
  { name: 'Priya Shah',     role: 'Senior Stylist',    calendarId: '' },
  { name: 'Jason Lee',      role: 'Senior Stylist',    calendarId: '' },
  { name: 'Sofia Petrov',   role: 'Stylist',           calendarId: '' },
  { name: 'Aiden Clarke',   role: 'Stylist',           calendarId: '' },
];

// Prices from framarsalon.com (CAD, before HST). Lengths are estimates: the site lists none.
const CUT = 'Cut & Finish', COLOUR = 'Colour', TEXTURE = 'Texture & Care', DRESSING = 'Hair Dressing';
const SERVICES = [
  // name, price, minutes, category, sub-category (as on framarsalon.com)
  ["Women's Cut & Finish – Stylist", 68, 60, CUT, "Women's Cut & Finish"],
  ["Women's Cut & Finish – Senior Stylist", 83, 60, CUT, "Women's Cut & Finish"],
  ["Women's Cut & Finish – Creative Director", 105, 60, CUT, "Women's Cut & Finish"],
  ["Men's Cut & Finish – Stylist", 44, 30, CUT, "Men's Cut & Finish"],
  ["Men's Cut & Finish – Senior Stylist", 52, 30, CUT, "Men's Cut & Finish"],
  ["Men's Cut & Finish – Creative Director", 62, 30, CUT, "Men's Cut & Finish"],
  ['Cleanse and Finish', 49, 45, CUT, 'Cleanse and Finish'],
  ['Cleanse and Finish – Creative Director', 60, 45, CUT, 'Cleanse and Finish'],
  ['Permanent Colour – Full Head', 115, 120, COLOUR, 'Permanent Colour'],
  ['Permanent Colour – Regrowth', 80, 90, COLOUR, 'Permanent Colour'],
  ['Semi-Permanent Colour', 80, 90, COLOUR, null],
  ['Highlights / Lowlights – Full Head', 200, 150, COLOUR, 'Highlights / Lowlights'],
  ['Highlights / Lowlights – Partial', 150, 120, COLOUR, 'Highlights / Lowlights'],
  ['Balayage', 220, 180, COLOUR, null],
  ['Permanent Wave (Perm)', 175, 120, TEXTURE, null],
  ['Keratin Treatment', 450, 180, TEXTURE, null],
  ['Conditioning Treatment', 55, 30, TEXTURE, null],
  ['Set and Style Finish', 90, 60, DRESSING, null],
  ['Updo Style', 140, 60, DRESSING, null],
  ['Set and Updo Style', 170, 90, DRESSING, null],
].map(([name, price, duration_minutes, category, subcategory], i) => ({
  name, price, duration_minutes, category, subcategory, sort_order: i + 1, is_active: true, staff_roles: staffRolesFor(name),
}));

// Who does each service: priced-by-level services go to that level; the rest to anyone
function staffRolesFor(name) {
  if (/– Creative Director$/.test(name)) return ['Creative Director'];
  if (/– Senior Stylist$/.test(name)) return ['Senior Stylist'];
  if (/– Stylist$/.test(name)) return ['Stylist'];
  if (name === 'Cleanse and Finish') return ['Stylist', 'Senior Stylist'];
  return null;
}

// What each level usually does, with rough weights
const BY_ROLE = {
  'Creative Director': [
    ["Women's Cut & Finish – Creative Director", 6], ["Men's Cut & Finish – Creative Director", 2],
    ['Cleanse and Finish – Creative Director', 2], ['Balayage', 3], ['Highlights / Lowlights – Full Head', 2],
    ['Keratin Treatment', 1], ['Updo Style', 1], ['Set and Updo Style', 1],
  ],
  'Senior Stylist': [
    ["Women's Cut & Finish – Senior Stylist", 6], ["Men's Cut & Finish – Senior Stylist", 3],
    ['Permanent Colour – Full Head', 2], ['Permanent Colour – Regrowth', 3], ['Highlights / Lowlights – Partial', 2],
    ['Permanent Wave (Perm)', 1], ['Set and Style Finish', 1],
  ],
  Stylist: [
    ["Women's Cut & Finish – Stylist", 5], ["Men's Cut & Finish – Stylist", 5], ['Cleanse and Finish', 3],
    ['Semi-Permanent Colour', 2], ['Conditioning Treatment', 2], ['Set and Style Finish', 1],
  ],
};

const FIRST = ['Olivia', 'Emma', 'Ava', 'Sophia', 'Mia', 'Isabella', 'Chloe', 'Grace', 'Hannah', 'Leah', 'Nadia', 'Yasmin', 'Mei', 'Ananya', 'Sara', 'Rachel', 'Laura', 'Nicole', 'Julia', 'Carmen', 'Fatima', 'Elena', 'Tara', 'Megan', 'Zoe', 'Liam', 'Noah', 'Ethan', 'Lucas', 'Daniel', 'Ryan', 'Omar', 'Kevin', 'Arjun', 'Matteo', 'David', 'Chris', 'Alex', 'Sam', 'Jordan', 'Victoria', 'Natalie', 'Diana', 'Monica', 'Kayla'];
const LAST = ['Chen', 'Patel', 'Rossi', 'Nguyen', 'Kim', 'Singh', 'Martin', 'Tremblay', 'Wong', 'Ali', 'Russo', 'Brown', 'Wilson', 'Khan', 'Lopez', 'Park', 'Greco', 'Murphy', 'Cohen', 'Silva', 'Ahmed', 'Fraser', 'Taylor', 'Lam', 'Costa'];

// Sample rows are recognisable: fictional 555-01xx numbers, one named blocked time
const SAMPLE_PHONE_PATTERN = '+1___55501__'; // SQL LIKE: +1 416|905 555 01xx
const SAMPLE_BLOCK_NOTE = 'Team education night';

// Deterministic randomness, so re-seeding gives the same book
let seed = 20261127;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = list => list[Math.floor(rand() * list.length)];
const weighted = pairs => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[0][0];
};

function makeClients() {
  const clients = [];
  const used = new Set();
  for (let i = 0; i < 45; i++) {
    let name;
    do { name = `${pick(FIRST)} ${pick(LAST)}`; } while (used.has(name));
    used.add(name);
    const area = i % 3 === 0 ? '416' : '905';
    const phone = `+1${area}55501${String(i).padStart(2, '0')}`; // fictional 555-01xx range
    const isMale = ['Liam', 'Noah', 'Ethan', 'Lucas', 'Daniel', 'Ryan', 'Omar', 'Kevin', 'Arjun', 'Matteo', 'David', 'Chris'].includes(name.split(' ')[0]);
    clients.push({ name, phone, isMale, weight: 1 + Math.floor(rand() * 4) });
  }
  return clients;
}

function serviceFor(member, client) {
  const options = BY_ROLE[member.role].filter(([n]) => (client.isMale ? !n.startsWith("Women's") && !/Updo|Balayage|Keratin|Highlights/.test(n) : !n.startsWith("Men's")));
  return weighted(options.length ? options : BY_ROLE[member.role]);
}

const toTime = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
const toMinutes = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

function makeBookings(businessId, clients, hoursByDay, services) {
  const now = DateTime.now().setZone(TZ);
  const today = now.startOf('day');
  const durations = Object.fromEntries(services.map(s => [s.name, parseInt(s.duration_minutes, 10) || 60]));
  const seen = new Set();
  const bookings = [];
  const walkIns = [];

  for (let offset = -56; offset <= 14; offset++) {
    const day = today.plus({ days: offset });
    const hours = hoursByDay[day.toFormat('cccc').toLowerCase()];
    if (!hours || hours.closed) continue;
    const open = toMinutes(hours.open), close = toMinutes(hours.close);
    // Busier in the past (it's history); lighter ahead, so callers can still find open times
    const fill = offset < 0 ? 0.62 : offset === 0 ? 0.5 : Math.max(0.12, 0.45 - offset * 0.025);

    for (const member of TEAM) {
      let t = open;
      while (t < close) {
        if (rand() > fill) { t += 30; continue; }
        const client = weighted(clients.map(c => [c, c.weight]));
        const service = serviceFor(member, client);
        const length = durations[service];
        if (!length) { t += 30; continue; } // service was removed from the menu
        if (t + length > close) break;

        const start = day.set({ hour: Math.floor(t / 60), minute: t % 60 });
        const past = start < now;
        let status = past ? 'completed' : 'confirmed';
        const r = rand();
        if (past && r < 0.05) status = 'no-show';
        else if (r > 0.95) status = 'cancelled';

        const source = weighted([['voice', 55], ['online', 20], ['manual', 25]]);
        // Made 1–10 days before the appointment, and always at least a day before this seed,
        // so real bookings (test calls) show up first under "Recent bookings"
        const createdAt = DateTime.min(now.minus({ days: 1, hours: Math.floor(rand() * 12) }), start.minus({ days: 1 + Math.floor(rand() * 10), hours: Math.floor(rand() * 8) }));
        const key = client.phone;
        bookings.push({
          business_id: businessId,
          created_at: createdAt.toUTC().toISO(),
          customer_name: client.name,
          customer_phone: client.phone,
          callback_number: client.phone,
          service_ids: [service],
          appointment_date: day.toISODate(),
          appointment_time: toTime(t),
          duration_minutes: length,
          special_requests: rand() < 0.2 ? pick(['Bringing a reference photo', 'Sensitive scalp', 'Keep the length, just tidy up', 'First time trying balayage', 'Wedding next weekend']) : 'none',
          status,
          is_new_customer: !seen.has(key),
          preferred_barber: member.name,
          service_count: 1,
          sms_sent: source !== 'manual',
          email_sent: false,
          reminder_sent: true,
          deposit_status: 'none',
          source,
          booked_by: source === 'manual' ? pick([member.name, SHOP.owner_name]) : null,
        });
        seen.add(key);
        t += length + (rand() < 0.5 ? 0 : 15);
        t = Math.ceil(t / 15) * 15;
      }
    }

    // A couple of walk-ins on past days
    if (offset < 0) {
      const count = Math.floor(rand() * 3);
      for (let i = 0; i < count; i++) {
        const client = pick(clients);
        const at = day.set({ hour: Math.floor(open / 60) + 1 + Math.floor(rand() * Math.max(1, (close - open) / 60 - 2)), minute: Math.floor(rand() * 4) * 15 });
        const member = pick(TEAM.filter(m => m.role === 'Stylist'));
        walkIns.push({
          business_id: businessId,
          customer_name: client.name,
          customer_phone: client.phone,
          service: client.isMale ? "Men's Cut & Finish – Stylist" : 'Cleanse and Finish',
          preferred_barber: member.name,
          status: 'served',
          created_at: at.toUTC().toISO(),
          notified_at: at.plus({ minutes: 10 }).toUTC().toISO(),
          served_at: at.plus({ minutes: 20 + Math.floor(rand() * 25) }).toUTC().toISO(),
        });
      }
    }
  }
  return { bookings, walkIns };
}

function makeBlocks(businessId) {
  // Next Wednesday evening: team education night (shows blocked time on the calendar)
  let wed = DateTime.now().setZone(TZ).plus({ days: 1 });
  while (wed.weekday !== 3) wed = wed.plus({ days: 1 });
  return [{
    business_id: businessId, repeat: 'none', start_date: wed.toISODate(), end_date: wed.toISODate(),
    weekdays: [], start_time: '18:00:00', end_time: '20:00:00', team_member: null, note: SAMPLE_BLOCK_NOTE,
  }];
}

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

// Sample activity only: bookings, clients, walk-ins, blocked time.
// Uses the shop's CURRENT hours, team and services, so edits made in the dashboard are kept.
async function seedData(business) {
  const id = business.id;
  // Only remove SAMPLE rows: sample customers all have fictional +1416/905-555-01xx numbers.
  // Real test calls, online and dashboard bookings are kept.
  console.log('🧹 Clearing old sample bookings, clients and walk-ins (real ones are kept)…');
  await must(supabase.from('bookings').delete().eq('business_id', id).like('customer_phone', SAMPLE_PHONE_PATTERN), 'clear sample bookings');
  await must(supabase.from('walk_in_queue').delete().eq('business_id', id).like('customer_phone', SAMPLE_PHONE_PATTERN), 'clear sample walk-ins');
  await must(supabase.from('clients').delete().eq('business_id', id).like('phone', SAMPLE_PHONE_PATTERN), 'clear sample clients');
  await must(supabase.from('calendar_blocks').delete().eq('business_id', id).eq('note', SAMPLE_BLOCK_NOTE), 'clear sample blocked time');
  const services = await must(supabase.from('services').select('name, duration_minutes').eq('business_id', id).eq('is_active', true), 'load services');
  const hoursByDay = business.business_hours || SHOP.business_hours;

  const clients = makeClients();
  const { bookings, walkIns } = makeBookings(id, clients, hoursByDay, services);
  const firstSeen = {};
  for (const b of bookings) if (!firstSeen[b.customer_phone] || b.created_at < firstSeen[b.customer_phone]) firstSeen[b.customer_phone] = b.created_at;
  const clientRows = clients
    .filter(c => firstSeen[c.phone])
    .map(c => ({ business_id: id, name: c.name, phone: c.phone, tags: [], created_at: firstSeen[c.phone], updated_at: firstSeen[c.phone] }));
  await must(supabase.from('clients').insert(clientRows), 'insert clients');

  for (let i = 0; i < bookings.length; i += 200) {
    await must(supabase.from('bookings').insert(bookings.slice(i, i + 200)), 'insert bookings');
  }
  if (walkIns.length) await must(supabase.from('walk_in_queue').insert(walkIns), 'insert walk-ins');

  const blocks = await supabase.from('calendar_blocks').insert(makeBlocks(id));
  if (blocks.error) console.warn('⚠️  Blocked time not added:', blocks.error.message);

  const upcoming = bookings.filter(b => b.status === 'confirmed').length;
  console.log(`🌱 Seeded ${clientRows.length} clients, ${bookings.length} bookings (${upcoming} upcoming), ${walkIns.length} walk-ins`);
}

// Replace the whole menu with Framar's (first run, or --reset-shop)
async function resetMenu(business) {
  await must(supabase.from('services').delete().eq('business_id', business.id), 'clear services');
  await must(supabase.from('services').insert(SERVICES.map(s => ({ ...s, business_id: business.id }))), 'insert services');
  console.log(`📋 Menu reset: ${SERVICES.length} services`);
}

// Fill in category, sub-category, order and who does it on services that match Framar's menu by
// name, without touching prices, lengths or anything the shop added itself
async function applyCategories(business) {
  const current = await must(supabase.from('services').select('id, name').eq('business_id', business.id), 'load services');
  let n = 0;
  for (const row of current) {
    const def = SERVICES.find(s => s.name === row.name);
    if (!def) continue;
    await must(supabase.from('services').update({ category: def.category, subcategory: def.subcategory, sort_order: def.sort_order, staff_roles: def.staff_roles }).eq('id', row.id), 'categorize');
    n++;
  }
  console.log(`🗂️  Categories set on ${n} of ${current.length} services`);
}

(async () => {
  const password = value('--password');
  if (password && !(password.length >= 8 && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password))) {
    throw new Error('Password needs 8+ characters, a capital letter, a number and a special character.');
  }

  let business = await must(supabase.from('businesses').select('*').eq('email', EMAIL).maybeSingle(), 'find demo');
  const isNew = !business;

  if (isNew) {
    if (!password) throw new Error('First run needs --password');
    const slugTaken = await must(supabase.from('businesses').select('id').eq('booking_slug', SHOP.booking_slug).maybeSingle(), 'check slug');
    business = await must(supabase.from('businesses').insert({
      ...SHOP,
      booking_slug: slugTaken ? `${SHOP.booking_slug}-demo` : SHOP.booking_slug,
      team_members: TEAM,
      barbers: TEAM,
      password_hash: await bcrypt.hash(password, 10),
    }).select('*').single(), 'create business');
    console.log(`🏪 Created ${business.name} (${business.id})`);
  } else {
    const updates = { plan: 'pro', is_active: true, subscription_status: 'active' };
    if (password) updates.password_hash = await bcrypt.hash(password, 10);
    business = await must(supabase.from('businesses').update(updates).eq('id', business.id).select('*').single(), 'update business');
    console.log(`🏪 Found ${business.name} (${business.id})${password ? ' — password changed' : ''}`);
  }

  if (isNew || flag('--reset-shop')) {
    if (!isNew) {
      business = await must(supabase.from('businesses').update({ ...SHOP, booking_slug: business.booking_slug, team_members: TEAM, barbers: TEAM })
        .eq('id', business.id).select('*').single(), 'reset business details');
    }
    await resetMenu(business);
  } else if (flag('--categorize') || flag('--reset-data')) {
    await applyCategories(business);
  }
  if (isNew || flag('--reset-shop') || flag('--reset-data')) {
    await seedData(business);
  }

  if (!flag('--no-phone')) {
    let phone = business.twilio_phone;
    if (!phone) {
      console.log('📞 Buying a 905 number…');
      phone = await provisionPhoneNumber(business, SHOP.city, SHOP.province);
      business = await must(supabase.from('businesses').update({ twilio_phone: phone, twilio_phone_number: phone })
        .eq('id', business.id).select('*').single(), 'save phone');
    }
    const services = await must(supabase.from('services').select('*').eq('business_id', business.id), 'load services');
    if (!business.vapi_assistant_id) {
      console.log('🤖 Creating the AI receptionist…');
      const assistantId = await createVapiAssistant(business, { services, businessHours: business.business_hours });
      business = await must(supabase.from('businesses').update({ vapi_assistant_id: assistantId })
        .eq('id', business.id).select('*').single(), 'save assistant');
    } else {
      await rebuildAndPatchVapiPrompt(business, services);
    }
    await attachPhoneNumber(phone, business.vapi_assistant_id, business.name);
    console.log(`✅ AI line ${phone} → assistant ${business.vapi_assistant_id}`);
  }

  console.log(`\nDone. Sign in at the dashboard with ${EMAIL}. Business id: ${business.id}`);
})().catch(err => { console.error('❌', err.message); process.exit(1); });
