#!/usr/bin/env node
'use strict';

/**
 * Create (or refresh) a demo account. Two shops (pick with --shop, default framar):
 *   framar     Framar Salon, demo@bimblyai.com (hair salon, Richmond Hill)
 *   fade-room  Fade Room, faderoom@bimblyai.com (barbershop, Toronto): the example shop in the
 *              website's Features screenshots
 *   minh-nail-bar  Minh Nail Bar, naildemo@bimblyai.com (nail salon, North York): the real salon's
 *              Fresha menu (categories, add-ons as their own services), made-up team of six
 *
 *   node scripts/create-demo-account.js --password '<password>'   # first run: creates everything
 *   node scripts/create-demo-account.js --reset-data               # new sample bookings/clients/walk-ins around the
 *                                                                  # shop's CURRENT hours and menu (keeps dashboard edits),
 *                                                                  # and sets categories on Framar's services
 *   node scripts/create-demo-account.js --categorize               # only set categories and who does each service
 *   node scripts/create-demo-account.js --reset-shop               # also reset details, hours, team and menu to Framar's
 *   node scripts/create-demo-account.js --no-phone                 # skip buying a phone number / AI
 *   node scripts/create-demo-account.js --password '<new>'         # change the demo password
 *   add --shop fade-room to any of these for the Fade Room demo
 *   --walk-ins-now   also put three walk-ins in the line right now (for screenshots; cleared on the next re-seed)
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
const { newStatusToken } = require('../server/queueService');
const { customerUrl } = require('../server/appUrl');

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

const FRAMAR_EMAIL = 'demo@bimblyai.com';
const TZ = 'America/Toronto';
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY);

// ── Shop details (framarsalon.com) ────────────────────────────────────────────
const FRAMAR_SHOP = {
  name: 'Framar Salon',
  owner_name: 'Daniela Moreno',
  email: FRAMAR_EMAIL,
  payments_mode: 'test', // demo shops always use Stripe's sandbox (no real money)
  billing_email: FRAMAR_EMAIL,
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

const FRAMAR_TEAM = [
  { name: 'Daniela Moreno', role: 'Creative Director', calendarId: '' },
  { name: 'Marco Bellini',  role: 'Creative Director', calendarId: '' },
  { name: 'Priya Shah',     role: 'Senior Stylist',    calendarId: '' },
  { name: 'Jason Lee',      role: 'Senior Stylist',    calendarId: '' },
  { name: 'Sofia Petrov',   role: 'Stylist',           calendarId: '' },
  { name: 'Aiden Clarke',   role: 'Stylist',           calendarId: '' },
];

// Prices from framarsalon.com (CAD, before HST). Lengths are estimates: the site lists none.
const CUT = 'Cut & Finish', COLOUR = 'Colour', TEXTURE = 'Texture & Care', DRESSING = 'Hair Dressing';
const FRAMAR_SERVICES = [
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
const FRAMAR_BY_ROLE = {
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

const FRAMAR_FIRST = ['Olivia', 'Emma', 'Ava', 'Sophia', 'Mia', 'Isabella', 'Chloe', 'Grace', 'Hannah', 'Leah', 'Nadia', 'Yasmin', 'Mei', 'Ananya', 'Sara', 'Rachel', 'Laura', 'Nicole', 'Julia', 'Carmen', 'Fatima', 'Elena', 'Tara', 'Megan', 'Zoe', 'Liam', 'Noah', 'Ethan', 'Lucas', 'Daniel', 'Ryan', 'Omar', 'Kevin', 'Arjun', 'Matteo', 'David', 'Chris', 'Alex', 'Sam', 'Jordan', 'Victoria', 'Natalie', 'Diana', 'Monica', 'Kayla'];
const FRAMAR_LAST = ['Chen', 'Patel', 'Rossi', 'Nguyen', 'Kim', 'Singh', 'Martin', 'Tremblay', 'Wong', 'Ali', 'Russo', 'Brown', 'Wilson', 'Khan', 'Lopez', 'Park', 'Greco', 'Murphy', 'Cohen', 'Silva', 'Ahmed', 'Fraser', 'Taylor', 'Lam', 'Costa'];

// ── Fade Room (fictional barbershop; same details as the website's Features screenshots) ──
const FADE_EMAIL = 'faderoom@bimblyai.com';
const FADE_SHOP = {
  name: 'Fade Room',
  owner_name: 'Jay Morris',
  email: FADE_EMAIL,
  payments_mode: 'test', // demo shops always use Stripe's sandbox (no real money)
  billing_email: FADE_EMAIL,
  phone: '+14165550142', // fictional 555-01xx
  address: '88 Dundas St W, Toronto, ON',
  city: 'Toronto',
  province: 'ON',
  business_type: 'Barbershop',
  plan: 'pro',
  is_active: true,
  subscription_status: 'active',
  timezone: TZ,
  supported_languages: ['en'],
  ai_name: 'Ava',
  queue_enabled: true,
  deposit_enabled: true,
  deposit_amount: 2000, // CA$20
  booking_slug: 'fade-room',
  business_hours: {
    monday:    { open: '10:00', close: '19:00', closed: true },
    tuesday:   { open: '10:00', close: '19:00', closed: false },
    wednesday: { open: '10:00', close: '19:00', closed: false },
    thursday:  { open: '10:00', close: '20:00', closed: false },
    friday:    { open: '10:00', close: '20:00', closed: false },
    saturday:  { open: '09:00', close: '17:00', closed: false },
    sunday:    { open: '10:00', close: '16:00', closed: false },
  },
};
const FADE_TEAM = [
  { name: 'Jay Morris',  role: 'Barber',     calendarId: '' },
  { name: 'Andre Silva', role: 'Barber',     calendarId: '' },
  { name: 'Kevin Tran',  role: 'Apprentice', calendarId: '' },
];
const FADE_SERVICES = [
  // name, price, minutes, category, description, who does it (null = everyone)
  ['Skin Fade', 40, 45, 'Cuts', null, ['Barber']],
  ['Classic Cut', 35, 30, 'Cuts', null, null],
  ['Kids Cut', 25, 30, 'Cuts', '12 and under', null],
  ['Beard Trim', 20, 20, 'Beard', 'Hot towel and line up', ['Barber']],
  ['Cut and Beard', 55, 60, 'Beard', null, ['Barber']],
  ['Line Up', 15, 15, 'Extras', null, null],
].map(([name, price, duration_minutes, category, description, staff_roles], i) => ({
  name, price, duration_minutes, category, subcategory: null, description, sort_order: i + 1, is_active: true, staff_roles,
}));
const FADE_BY_ROLE = {
  Barber: [['Skin Fade', 6], ['Classic Cut', 3], ['Cut and Beard', 3], ['Beard Trim', 2], ['Kids Cut', 1], ['Line Up', 1]],
  Apprentice: [['Classic Cut', 4], ['Kids Cut', 3], ['Line Up', 3]],
};
// First names include the clients already shown in the old screenshots
const FADE_FIRST = ['Marcus', 'Dev', 'Omar', 'Liam', 'Kevin', 'Tyler', 'Andre', 'Jordan', 'Mateo', 'Ben', 'Noah', 'Ethan', 'Lucas', 'Daniel', 'Ryan', 'Arjun', 'David', 'Chris', 'Alex', 'Sam', 'Jamal', 'Malik', 'Hassan', 'Tariq', 'Leo', 'Nathan', 'Isaac', 'Owen', 'Caleb', 'Adrian', 'Victor', 'Felix', 'Raj', 'Ahmed', 'Darius'];
const FADE_LAST = ['Reid', 'Patel', 'Haddad', 'Chen', 'Brooks', 'Nguyen', 'Lopes', 'Ellis', 'Rossi', 'Carter', 'Singh', 'Brown', 'Wilson', 'Khan', 'Park', 'Murphy', 'Silva', 'Ahmed', 'Fraser', 'Taylor', 'Lam', 'Costa', 'Okafor', 'Mensah', 'Tremblay'];
const FADE_LUNCH = { weekdays: [2, 3, 4, 5], start: 13 * 60, end: 13 * 60 + 30 }; // Tue–Fri 1:00–1:30pm

// ── Minh Nail Bar (real Toronto salon's menu, copied for a nail salon demo; made-up team) ──
// Generated from the Minh Nail Bar Fresha menu (services, add-ons, prices, times and descriptions as listed there)
const MINH_SERVICES_RAW = [
  [
  "Shellac Manicure & Shellac Pedicure",
  87.0,
  100,
  "Manicures & Pedicures",
  "Signature Pairings",
  "Hands done, toes done, easy choice. ✨ A fresh shellac finish for a polished hands-and-toes look.",
  null
  ],
  [
  "Shellac Manicure & Classic Pedicure",
  77.0,
  90,
  "Manicures & Pedicures",
  "Signature Pairings",
  "A little shellac up top, a little self-care below. 💅 Shellac for your hands with classic care for your toes.",
  null
  ],
  [
  "Classic Manicure & Classic Pedicure",
  62.0,
  75,
  "Manicures & Pedicures",
  "Signature Pairings",
  "Clean, simple, timeless. A fresh mani-pedi pairing for natural nails, tidy cuticles, and an effortless polished look.",
  null
  ],
  [
  "Classic Manicure & Shellac Pedicure",
  72.0,
  90,
  "Manicures & Pedicures",
  "Signature Pairings",
  "Classic hands, shellac toes. Perfect if you prefer a natural manicure with a polished shellac finish on your toes.",
  null
  ],
  [
  "Deluxe Classic Manicure & Deluxe Classic Pedicure",
  100.0,
  105,
  "Manicures & Pedicures",
  "Signature Pairings",
  "Soft, clean, and fully cared for. A deluxe natural-nail pairing with aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for hands and feet that feel smoother, softer, and refreshed.",
  null
  ],
  [
  "Shellac Manicure & Deluxe Shellac Pedicure",
  105.0,
  120,
  "Manicures & Pedicures",
  "Signature Pairings",
  "Hands polished, feet fully spoiled. Shellac for your hands paired with our deluxe pedicure upgrade: aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for the ultimate foot-care refresh.",
  null
  ],
  [
  "Deluxe Shellac Manicure & Deluxe Shellac Pedicure",
  125.0,
  135,
  "Manicures & Pedicures",
  "Signature Pairings",
  "The full treat-yourself experience. Shellac finish for hands and feet, paired with our deluxe spa upgrade: aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for a head-to-toe polished, pampered finish.",
  null
  ],
  [
  "Classic Manicure",
  25.0,
  35,
  "Manicures & Pedicures",
  "Manicures",
  "Clean, fresh, and effortlessly polished. A simple manicure for natural nails, tidy cuticles, and a neat finished look.",
  null
  ],
  [
  "Shellac Manicure",
  40.0,
  45,
  "Manicures & Pedicures",
  "Manicures",
  "A clean shellac finish for fresh, polished nails with a little extra “done” energy.",
  null
  ],
  [
  "Deluxe Classic Manicure",
  45.0,
  45,
  "Manicures & Pedicures",
  "Manicures",
  "Classic nail care, upgraded into a full hand-care ritual. Includes an aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for hands that feel softer, smoother, and beautifully refreshed.",
  null
  ],
  [
  "Deluxe Shellac Manicure",
  60.0,
  60,
  "Manicures & Pedicures",
  "Manicures",
  "A shellac finish with the full deluxe treatment. Enjoy an aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for a polished look with extra hand-care indulgence.",
  null
  ],
  [
  "Classic Pedicure",
  40.0,
  45,
  "Manicures & Pedicures",
  "Pedicures",
  "Fresh toes, clean cuticles, happy feet. A simple pedicure for grooming, care, and a neat polished finish.",
  null
  ],
  [
  "Shellac Pedicure",
  50.0,
  50,
  "Manicures & Pedicures",
  "Pedicures",
  "A clean shellac finish for fresh-looking toes with that just-done feeling.",
  null
  ],
  [
  "Deluxe Classic Pedicure",
  60.0,
  55,
  "Manicures & Pedicures",
  "Pedicures",
  "Your classic pedicure, taken all the way up. This deluxe upgrade includes an aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for softer-feeling, smoother, refreshed feet.",
  null
  ],
  [
  "Deluxe Shellac Pedicure",
  70.0,
  60,
  "Manicures & Pedicures",
  "Pedicures",
  "Shellac toes, but make it a spa moment. Includes an aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for feet that feel deeply refreshed and beautifully cared for.",
  null
  ],
  [
  "Regular Polish Change - Hands",
  15.0,
  20,
  "Manicures & Pedicures",
  "Polish Change",
  "Fresh colour, quick reset. A simple polish refresh for hands when your nails need a clean new shade.",
  null
  ],
  [
  "Regular Polish Change - Feet",
  20.0,
  20,
  "Manicures & Pedicures",
  "Polish Change",
  "Fresh toes, fast refresh. A simple polish change for feet when you want clean colour without the full pedicure.",
  null
  ],
  [
  "Shellac Polish Change - Hands",
  30.0,
  35,
  "Manicures & Pedicures",
  "Polish Change",
  "Fresh shellac finish, quick reset. A simple hands refresh when you want your nails looking polished again.",
  null
  ],
  [
  "Shellac Polish Change - Feet",
  35.0,
  35,
  "Manicures & Pedicures",
  "Polish Change",
  "Fresh shellac finish, easy reset. A simple toes refresh when your pedicure needs a clean update.",
  null
  ],
  [
  "Aprés Gel-X Extension",
  80.0,
  90,
  "Nail Enhancements",
  "Gel-X",
  "A premium soft-gel extension system with a lightweight, modern feel. Perfect for a clean, elevated nail look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician"
  ]
  ],
  [
  "Bio Gel Extension",
  75.0,
  90,
  "Nail Enhancements",
  "Bio Gel",
  "A structured gel enhancement for a polished, supported nail look. Great if you want extra shape, structure, or added length.",
  [
  "Master Nail Artist",
  "Senior Nail Technician"
  ]
  ],
  [
  "Bio Gel Overlay",
  60.0,
  60,
  "Nail Enhancements",
  "Bio Gel",
  "Strength without extra length. Bio Gel overlay adds structure over your natural nails for a clean, reinforced finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Bio Gel Refill",
  60.0,
  75,
  "Nail Enhancements",
  "Bio Gel",
  "Keep your Bio Gel set looking fresh. A maintenance service to rebalance growth and refresh the finished look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Acrylic Extension",
  75.0,
  90,
  "Nail Enhancements",
  "Acrylic",
  "Classic added length with a strong, sculpted feel. Perfect when you want a bold, enhanced nail look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician"
  ]
  ],
  [
  "Acrylic Overlay",
  60.0,
  60,
  "Nail Enhancements",
  "Acrylic",
  "Acrylic strength without extra length. Adds structure over your natural nails for a reinforced, polished finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Acrylic Refill",
  60.0,
  75,
  "Nail Enhancements",
  "Acrylic",
  "Keep your acrylic set looking fresh. A maintenance service to rebalance growth and refresh the finished look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Shellac Polish Removal (With Service)",
  5.0,
  10,
  "Removals & Repairs",
  "Removals",
  "For shellac removal before a new service. We’ll remove your current shellac so your nails are ready for your next fresh finish.",
  null
  ],
  [
  "Shellac Polish Removal (Without Service)",
  10.0,
  15,
  "Removals & Repairs",
  "Removals",
  "Shellac removal only. This option is for clients who need shellac removed without booking a new manicure or pedicure.",
  null
  ],
  [
  "Nail Set Removal — Done at Minh Nail Bar (Gel-X / Bio / Acrylic)",
  15.0,
  25,
  "Removals & Repairs",
  "Removals",
  "For Gel-X, Bio Gel, or Acrylic sets originally done at Minh Nail Bar. We’ll remove the set with care before your next service or as a standalone removal.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Nail Set Removal — Done Elsewhere (Gel-X / Bio / Acrylic)",
  20.0,
  25,
  "Removals & Repairs",
  "Removals",
  "For Gel-X, Bio Gel, or Acrylic sets done at another salon. Removal may take extra care depending on the product, application, and condition of the existing set.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Shellac Nail Repair — Within 7 Days",
  0,
  15,
  "Removals & Repairs",
  "Repairs",
  "Covered by our Minh Nail Bar service guarantee if booked within 7 calendar days / 168 hours from the completion of your original shellac service. No charge for eligible shellac nail repairs.",
  null
  ],
  [
  "Shellac Nail Repair — After 7 Days",
  5.0,
  15,
  "Removals & Repairs",
  "Repairs",
  "For shellac nail repairs booked more than 7 calendar days / 168 hours after the completion of your original shellac service. Repairs are $5 per nail that needs repair.",
  null
  ],
  [
  "Nail Enhancement Repair — Within 10 Days (Gel-X / Bio / Acrylic)",
  0,
  15,
  "Removals & Repairs",
  "Repairs",
  "Covered by our Minh Nail Bar service guarantee if booked within 10 calendar days / 240 hours from the completion of your original Gel-X, Bio Gel, or Acrylic service. No charge for eligible enhancement repairs.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Nail Enhancement Repair — After 10 Days (Gel-X / Bio / Acrylic)",
  8.0,
  15,
  "Removals & Repairs",
  "Repairs",
  "For Gel-X, Bio Gel, or Acrylic repairs booked more than 10 calendar days / 240 hours after the completion of your original enhancement service. Repairs start at $8 per nail that needs repair.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Classic Manicure & Classic Pedicure (Youth)",
  47.0,
  45,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "A fresh hands-and-toes reset. Simple nail care with tidy cuticles, clean shaping, and a polished finish.",
  null
  ],
  [
  "Classic Manicure (Youth)",
  20.0,
  20,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "Clean nails, fresh finish. A simple manicure with light care, tidy shaping, and a polished look.",
  null
  ],
  [
  "Classic Pedicure (Youth)",
  30.0,
  25,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "Fresh toes, clean finish. A simple pedicure with light care, tidy nails, and a polished toe look.",
  null
  ],
  [
  "Polish Change - Hands (Youth)",
  10.0,
  15,
  "Youth Menu (12 & under)",
  "Polish Change",
  "Quick colour refresh, easy choice. A simple polish change for hands when it’s time for a new shade.",
  null
  ],
  [
  "Polish Change - Feet (Youth)",
  15.0,
  15,
  "Youth Menu (12 & under)",
  "Polish Change",
  "Fresh toes, quick reset. A simple polish change for feet when they want a clean new shade.",
  null
  ],
  [
  "Shellac Manicure & Shellac Pedicure (Youth)",
  67.0,
  70,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "Hands done, toes done, fully polished. ✨ A shellac finish for a fresh hands-and-toes look.",
  null
  ],
  [
  "Shellac Manicure (Youth)",
  30.0,
  30,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "A clean shellac finish for fresh, polished nails. Great when you want your hands to feel a little more done.",
  null
  ],
  [
  "Shellac Pedicure (Youth)",
  40.0,
  30,
  "Youth Menu (12 & under)",
  "Manicures & Pedicures",
  "A clean shellac finish for fresh-looking toes. Great when you want a polished toe look with a finished feel.",
  null
  ],
  [
  "Shellac Polish Change - Hands (Youth)",
  20.0,
  25,
  "Youth Menu (12 & under)",
  "Polish Change",
  "Fresh shellac finish, quick reset. A simple hands refresh when it’s time for a new look.",
  null
  ],
  [
  "Shellac Polish Change - Feet (Youth)",
  25.0,
  25,
  "Youth Menu (12 & under)",
  "Polish Change",
  "Fresh shellac finish, easy reset. A simple toes refresh when it’s time for a new look.",
  null
  ],
  [
  "Brow",
  15.0,
  15,
  "Waxing",
  "Face",
  "Clean brows, sharper shape. A quick brow wax to tidy and define your natural brow line.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Brow Waxing & Tinting",
  30.0,
  25,
  "Waxing",
  "Face",
  "Shape and shade in one visit. Brow waxing with tinting for a cleaner, more defined brow look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Upper Lip",
  10.0,
  10,
  "Waxing",
  "Face",
  "Quick, clean, and simple. A gentle upper lip wax for a smoother, freshly maintained finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Chin",
  10.0,
  10,
  "Waxing",
  "Face",
  "Small area, big refresh. A quick chin wax to remove unwanted hair and keep the area looking clean.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Sideburns",
  10.0,
  10,
  "Waxing",
  "Face",
  "Clean up the sides with ease. A simple sideburn wax for a smoother, more polished facial finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Full Face",
  40.0,
  35,
  "Waxing",
  "Face",
  "Fresh face, clean finish. Full face waxing for a smoother, more even-looking facial area.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Neck",
  15.0,
  15,
  "Waxing",
  "Face",
  "Tidy neckline, cleaner finish. A neck wax to remove unwanted hair and keep the area looking maintained.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Underarm",
  15.0,
  10,
  "Waxing",
  "Body",
  "Smooth underarms, easy reset. A quick underarm wax for a clean, freshly maintained feel.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Half Arms",
  25.0,
  25,
  "Waxing",
  "Body",
  "Smooth where it counts. Half arm waxing for a clean, maintained look on the lower or upper arms.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Full Arms",
  35.0,
  35,
  "Waxing",
  "Body",
  "Full arm refresh. A complete arm wax for a smoother, cleaner, and more polished look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Chest",
  30.0,
  30,
  "Waxing",
  "Body",
  "Clean chest, fresh finish. Chest waxing for a smoother, well-maintained look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Full Back — Women",
  40.0,
  40,
  "Waxing",
  "Body",
  "Smooth back, clean reset. Full back waxing for a fresh, maintained finish",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Full Back — Men",
  50.0,
  45,
  "Waxing",
  "Body",
  "Clean back, sharp reset. Full back waxing for a smoother, well-maintained look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Half Legs",
  30.0,
  25,
  "Waxing",
  "Body",
  "Smooth legs, lighter commitment. Half leg waxing for a clean finish on the upper or lower legs.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Full Legs",
  50.0,
  50,
  "Waxing",
  "Body",
  "Full leg smoothness, fully handled. Complete leg waxing for a clean, polished finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Toes",
  10.0,
  10,
  "Waxing",
  "Body",
  "Tiny detail, cleaner finish. Toe waxing for a neat, maintained look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Bikini (Women's Only)",
  25.0,
  25,
  "Waxing",
  "Body",
  "Clean bikini-line maintenance. Bikini waxing for a tidy, refreshed finish.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Brow Tinting",
  15.0,
  15,
  "Tinting",
  null,
  "Soft definition, no extra fuss. Brow tinting helps enhance your natural brows for a fuller, more polished look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Lash Tinting",
  20.0,
  20,
  "Tinting",
  null,
  "Darker-looking lashes, easy refresh. Lash tinting helps enhance your natural lashes for a more defined, low-effort look.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Ombre",
  15.0,
  15,
  "Add-ons",
  "Finishes & French",
  "A soft blended finish that fades smoothly from one shade or tone into another.",
  null
  ],
  [
  "Cat-Eye",
  15.0,
  15,
  "Add-ons",
  "Finishes & French",
  "A magnetic finish with a dimensional, light-catching effect.",
  null
  ],
  [
  "Chrome",
  15.0,
  15,
  "Add-ons",
  "Finishes & French",
  "A reflective finish for a bold, polished nail look.",
  null
  ],
  [
  "French Tips",
  15.0,
  25,
  "Add-ons",
  "Finishes & French",
  "Want a clean, timeless detail? Add French tips for a polished finish on regular polish, shellac, or nail enhancement services.",
  null
  ],
  [
  "Deep French Tips",
  20.0,
  30,
  "Add-ons",
  "Finishes & French",
  "A deeper, more dramatic French tip style with a bolder tip design and a more defined finish.",
  null
  ],
  [
  "Medium Length Add-On",
  5.0,
  10,
  "Add-ons",
  "Length",
  "Add this if you want medium length with your nail enhancement service.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Long Length Add-On",
  10.0,
  15,
  "Add-ons",
  "Length",
  null,
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Extra Long Length Add-On",
  15.0,
  20,
  "Add-ons",
  "Length",
  "Add this if you want extra long length with your nail enhancement service.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Basic Nail Art",
  15.0,
  20,
  "Add-ons",
  "Nail Art",
  "Starting at $15. Final price depends on your design and will be confirmed with your technician at the salon. Best for simple accents, dots, lines, or minimal designs.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ],
  [
  "Advanced Nail Art - Tier 1",
  25.0,
  30,
  "Add-ons",
  "Nail Art",
  "Starting at $25. Final price depends on your design and will be confirmed with your technician at the salon. Best for slightly more detailed nail art.",
  [
  "Master Nail Artist",
  "Senior Nail Technician"
  ]
  ],
  [
  "Advanced Nail Art - Tier 2",
  45.0,
  45,
  "Add-ons",
  "Nail Art",
  "Starting at $45. Final price depends on your design and will be confirmed with your technician at the salon. Best for detailed designs with multiple elements.",
  [
  "Master Nail Artist"
  ]
  ],
  [
  "Advanced Nail Art - Tier 3",
  60.0,
  75,
  "Add-ons",
  "Nail Art",
  "Starting at $60. Final price depends on your design and will be confirmed with your technician at the salon. Best for detailed or time-intensive nail art.",
  [
  "Master Nail Artist"
  ]
  ],
  [
  "Deluxe Spa Upgrade",
  20.0,
  15,
  "Add-ons",
  "Spa & Care",
  "Add our 5-step spa upgrade with aromatic soak, mineral salt, sugar scrub, mud mask, and massage butter for a softer, more refreshed finish.",
  null
  ],
  [
  "Extra Massage — 10 min",
  15.0,
  10,
  "Add-ons",
  "Spa & Care",
  "A quick massage extension for a little extra relaxation during your service.",
  null
  ],
  [
  "Extra Massage — 20 min",
  30.0,
  20,
  "Add-ons",
  "Spa & Care",
  "More time to unwind with an extended massage added to your appointment.",
  null
  ],
  [
  "Extra Massage — 30 min",
  45.0,
  30,
  "Add-ons",
  "Spa & Care",
  "The full extra-relaxation add-on for clients who want a longer, more pampered service.",
  null
  ],
  [
  "Paraffin Add-On",
  15.0,
  10,
  "Add-ons",
  "Spa & Care",
  "A warm paraffin treatment for softer-feeling hands or feet.",
  null
  ],
  [
  "Cuticle Cleaning",
  10.0,
  10,
  "Add-ons",
  "Spa & Care",
  "Select this add-on if you have overgrown cuticles, dry skin, or buildup around your nails and would like a detailed cuticle cleanup for a cleaner finish.",
  null
  ],
  [
  "Shellac Removal — With Service",
  5.0,
  10,
  "Add-ons",
  "Removal",
  "Add this if you need shellac removed before your service.",
  null
  ],
  [
  "Bio-Gel / Acrylic / Gel-X Removal — With Service",
  15.0,
  25,
  "Add-ons",
  "Removal",
  "Add this if Gel-X, Bio Gel, or Acrylic needs removal.",
  [
  "Master Nail Artist",
  "Senior Nail Technician",
  "Nail Technician"
  ]
  ]
  ];

const MINH_EMAIL = 'naildemo@bimblyai.com';
const MINH_SHOP = {
  name: 'Minh Nail Bar',
  owner_name: 'Linh Tran',
  email: MINH_EMAIL,
  payments_mode: 'test', // demo shops always use Stripe's sandbox (no real money)
  billing_email: MINH_EMAIL,
  phone: '+14165550155', // fictional 555-01xx; the real salon's number is not used
  address: '28 Finch Avenue West, Unit 106, North York, Ontario',
  city: 'Toronto',
  province: 'ON',
  business_type: 'Nail Salon',
  plan: 'pro',
  is_active: true,
  subscription_status: 'active',
  timezone: TZ,
  supported_languages: ['en'],
  ai_name: 'Lily',
  queue_enabled: true,
  deposit_enabled: false, // the real salon books deposit-free
  booking_slug: 'minh-nail-bar',
  business_hours: { // from their Fresha page
    monday:    { open: '10:00', close: '20:00', closed: false },
    tuesday:   { open: '10:00', close: '20:00', closed: false },
    wednesday: { open: '10:00', close: '20:00', closed: false },
    thursday:  { open: '10:00', close: '20:00', closed: false },
    friday:    { open: '10:00', close: '20:00', closed: false },
    saturday:  { open: '10:00', close: '19:00', closed: false },
    sunday:    { open: '10:00', close: '18:00', closed: false },
  },
};
// Made-up names (not the salon's real staff), six levels of experience
const MINH_TEAM = [
  { name: 'Linh Tran',   role: 'Master Nail Artist',     calendarId: '' },
  { name: 'Hannah Park', role: 'Senior Nail Technician', calendarId: '' },
  { name: 'Sofia Reyes', role: 'Senior Nail Technician', calendarId: '' },
  { name: 'Kim Nguyen',  role: 'Nail Technician',        calendarId: '' },
  { name: 'Maya Chen',   role: 'Nail Technician',        calendarId: '' },
  { name: 'Jess Wong',   role: 'Junior Nail Technician', calendarId: '' },
];
const MINH_SERVICES = MINH_SERVICES_RAW.map(([name, price, duration_minutes, category, subcategory, description, staff_roles], i) => ({
  name, price, duration_minutes, category, subcategory, description, sort_order: i + 1, is_active: true, staff_roles,
}));
// What each level usually books (add-ons and free repairs are left out of the sample book)
const minhWeights = role => MINH_SERVICES
  .filter(s => s.category !== 'Add-ons' && s.price > 0 && (!s.staff_roles || s.staff_roles.includes(role)))
  .filter(s => s.name !== 'Full Back — Men')
  .map(s => {
    let w = { 'Manicures & Pedicures': 4, 'Nail Enhancements': 4, 'Youth Menu (12 & under)': 1, 'Waxing': 1, 'Tinting': 1, 'Removals & Repairs': 1 }[s.category] || 1;
    if (role === 'Junior Nail Technician' && /Polish Change|Classic/.test(s.name)) w += 3;
    if (role === 'Master Nail Artist' && s.category === 'Nail Enhancements') w += 4;
    return [s.name, w];
  });
const MINH_BY_ROLE = Object.fromEntries([...new Set(MINH_TEAM.map(m => m.role))].map(r => [r, minhWeights(r)]));
const MINH_FIRST = ['Sarah', 'Grace', 'Emily', 'Jasmine', 'Olivia', 'Chloe', 'Mia', 'Ava', 'Hannah', 'Natalie', 'Vanessa', 'Rachel', 'Priya', 'Aisha', 'Mei', 'Yuna', 'Anika', 'Leila', 'Tina', 'Amanda', 'Nicole', 'Stephanie', 'Kayla', 'Bianca', 'Daniela', 'Fatima', 'Sana', 'Julia', 'Lauren', 'Michelle', 'Diana', 'Ivy', 'Zara', 'Noor', 'Kelly'];
const MINH_LAST = ['Kim', 'Lee', 'Park', 'Nguyen', 'Tran', 'Chen', 'Wong', 'Patel', 'Singh', 'Ali', 'Khan', 'Garcia', 'Lopez', 'Rossi', 'Smith', 'Brown', 'Wilson', 'Martin', 'Tremblay', 'Ahmed', 'Hosseini', 'Rahimi', 'Lam', 'Cheng', 'Costa'];

const PROFILES = {
  framar: {
    shop: FRAMAR_SHOP, team: FRAMAR_TEAM, services: FRAMAR_SERVICES, byRole: FRAMAR_BY_ROLE,
    first: FRAMAR_FIRST, last: FRAMAR_LAST,
    male: ['Liam', 'Noah', 'Ethan', 'Lucas', 'Daniel', 'Ryan', 'Omar', 'Kevin', 'Arjun', 'Matteo', 'David', 'Chris'],
    serviceFor: (...a) => framarServiceFor(...a),
    notes: ['Bringing a reference photo', 'Sensitive scalp', 'Keep the length, just tidy up', 'First time trying balayage', 'Wedding next weekend'],
    walkIn: client => ({
      member: pick(FRAMAR_TEAM.filter(m => m.role === 'Stylist')),
      service: client.isMale ? "Men's Cut & Finish – Stylist" : 'Cleanse and Finish',
    }),
    blockNote: 'Team education night',
    blocks: id => framarBlocks(id),
  },
  'fade-room': {
    shop: FADE_SHOP, team: FADE_TEAM, services: FADE_SERVICES, byRole: FADE_BY_ROLE,
    first: FADE_FIRST, last: FADE_LAST, male: FADE_FIRST,
    density: 0.55, clientCount: 95,
    regulars: [
      ['Marcus Reid', 'Number 1 on the sides, blended into a 3. Likes the beard lined up.', ['Regular', 'VIP']],
      ['Dev Patel', 'Keeps some length on top. Books every three weeks.', ['Regular']],
      ['Omar Haddad', 'Hot towel on the beard trim.', ['Regular']],
    ],
    serviceFor: member => weighted(FADE_BY_ROLE[member.role]),
    notes: ['Low fade, #2 on top', 'Keep the length on top', 'Shape up the beard too', 'First time here', 'Bringing a reference photo'],
    walkIn: () => {
      const service = weighted([['Classic Cut', 4], ['Line Up', 3], ['Skin Fade', 3]]);
      const member = service === 'Skin Fade' ? pick(FADE_TEAM.filter(m => m.role === 'Barber')) : pick(FADE_TEAM);
      return { member, service };
    },
    // Lunch break, shown as blocked time on the calendar
    skip: (day, t) => FADE_LUNCH.weekdays.includes(day.weekday) && t >= FADE_LUNCH.start && t < FADE_LUNCH.end,
    blockNote: 'Lunch',
    blocks: id => [{
      business_id: id, repeat: 'weekly', start_date: DateTime.now().setZone(TZ).minus({ days: 60 }).toISODate(), end_date: null,
      weekdays: FADE_LUNCH.weekdays, start_time: '13:00:00', end_time: '13:30:00', team_member: null, note: 'Lunch',
    }],
  },
  'minh-nail-bar': {
    shop: MINH_SHOP, team: MINH_TEAM, services: MINH_SERVICES, byRole: MINH_BY_ROLE,
    first: MINH_FIRST, last: MINH_LAST, male: [],
    serviceFor: member => weighted(MINH_BY_ROLE[member.role]),
    density: 0.5, clientCount: 99,
    regulars: [
      ['Sarah Kim', 'Short almond shape, neutral colours. Usually books with Hannah.', ['Regular', 'VIP']],
      ['Grace Lee', 'Gel-X every three weeks. Likes chrome finishes.', ['Regular']],
      ['Priya Patel', 'Sensitive skin: no cuticle nippers, gentle file only.', ['Regular']],
    ],
    notes: ['Short almond shape', 'Bringing an inspo photo', 'Removing a set from another salon', 'Wedding on Saturday', 'Prefers neutral colours'],
    walkIn: () => {
      const service = weighted([['Regular Polish Change - Hands', 3], ['Classic Manicure', 3], ['Shellac Polish Change - Hands', 2], ['Brow', 1]]);
      const member = pick(MINH_TEAM.filter(m => /^(Nail Technician|Junior Nail Technician)$/.test(m.role) && !(service === 'Brow' && m.role.startsWith('Junior'))));
      return { member, service };
    },
    blockNote: 'Team training',
    blocks: id => {
      let mon = DateTime.now().setZone(TZ).plus({ days: 1 });
      while (mon.weekday !== 1) mon = mon.plus({ days: 1 });
      return [{ business_id: id, repeat: 'none', start_date: mon.toISODate(), end_date: mon.toISODate(), weekdays: [], start_time: '10:00:00', end_time: '11:00:00', team_member: null, note: 'Team training' }];
    },
  },
};
const SHOP_KEY = value('--shop') || 'framar';
const P = PROFILES[SHOP_KEY];
if (!P) throw new Error(`Unknown --shop ${SHOP_KEY}. Use one of: ${Object.keys(PROFILES).join(', ')}`);
const SHOP = P.shop, TEAM = P.team, SERVICES = P.services, BY_ROLE = P.byRole, EMAIL = SHOP.email;

// Sample rows are recognisable: fictional 555-01xx numbers, one named blocked time
const SAMPLE_PHONE_PATTERN = '+1___55501__'; // SQL LIKE: +1 416|905 555 01xx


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
  const count = Math.min(P.clientCount || 45, 99); // fictional 555-0100..0199 range per area code
  for (let i = 0; i < count; i++) {
    let name = (P.regulars || [])[i] && P.regulars[i][0];
    if (!name) do { name = `${pick(P.first)} ${pick(P.last)}`; } while (used.has(name));
    used.add(name);
    const area = i % 3 === 0 ? '416' : '905';
    const phone = `+1${area}55501${String(i).padStart(2, '0')}`; // fictional 555-01xx range
    const isMale = P.male.includes(name.split(' ')[0]);
    clients.push({ name, phone, isMale, weight: (P.regulars || [])[i] ? 2 : 1 + Math.floor(rand() * 4) });
  }
  return clients;
}

function framarServiceFor(member, client) {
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
    const fill = (P.density || 1) * (offset < 0 ? 0.62 : offset === 0 ? 0.5 : Math.max(0.12, 0.45 - offset * 0.025));

    for (const member of TEAM) {
      let t = open;
      while (t < close) {
        if (rand() > fill) { t += 30; continue; }
        const client = weighted(clients.map(c => [c, c.weight]));
        if (P.skip && P.skip(day, t)) { t += 30; continue; }
        const service = P.serviceFor(member, client);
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
          special_requests: rand() < 0.2 ? pick(P.notes) : 'none',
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
        const { member, service } = P.walkIn(client);
        walkIns.push({
          business_id: businessId,
          customer_name: client.name,
          customer_phone: client.phone,
          service,
          preferred_barber: member.name,
          status: 'served',
          created_at: at.toUTC().toISO(),
          notified_at: at.plus({ minutes: 10 }).toUTC().toISO(),
          served_at: at.plus({ minutes: 20 + Math.floor(rand() * 25) }).toUTC().toISO(),
        });
      }
    }
  }
  // Optional: three walk-ins in the line right now (screenshots of the Walk-ins page)
  if (flag('--walk-ins-now')) {
    [[18, 'notified'], [9, 'waiting'], [4, 'waiting']].forEach(([mins, status], i) => {
      const client = clients[clients.length - 1 - i];
      const { member, service } = P.walkIn(client);
      walkIns.push({
        business_id: businessId, customer_name: client.name, customer_phone: client.phone, service,
        preferred_barber: i === 2 ? null : member.name, status,
        created_at: now.minus({ minutes: mins }).toUTC().toISO(),
        notified_at: status === 'notified' ? now.minus({ minutes: 2 }).toUTC().toISO() : null,
        // so each has a "your place in line" page (/line/<token>), like a real check-in
        queue_status_token: newStatusToken(),
      });
    });
  }
  return { bookings, walkIns };
}

function framarBlocks(businessId) {
  // Next Wednesday evening: team education night (shows blocked time on the calendar)
  let wed = DateTime.now().setZone(TZ).plus({ days: 1 });
  while (wed.weekday !== 3) wed = wed.plus({ days: 1 });
  return [{
    business_id: businessId, repeat: 'none', start_date: wed.toISODate(), end_date: wed.toISODate(),
    weekdays: [], start_time: '18:00:00', end_time: '20:00:00', team_member: null, note: 'Team education night',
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
  await must(supabase.from('calendar_blocks').delete().eq('business_id', id).eq('note', P.blockNote), 'clear sample blocked time');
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
  // Notes and tags on a few named regulars (shown on the client profile)
  for (const [name, notes, tags] of P.regulars || []) {
    await must(supabase.from('clients').update({ notes, tags }).eq('business_id', id).eq('name', name), 'client notes');
  }

  for (let i = 0; i < bookings.length; i += 200) {
    await must(supabase.from('bookings').insert(bookings.slice(i, i + 200)), 'insert bookings');
  }
  if (walkIns.length) await must(supabase.from('walk_in_queue').insert(walkIns), 'insert walk-ins');
  const lastInLine = walkIns.filter(w => w.queue_status_token).pop();
  if (lastInLine) console.log(`🚶 Place-in-line page of the last walk-in: ${customerUrl('/line/' + lastInLine.queue_status_token)}`);

  const blocks = await supabase.from('calendar_blocks').insert(P.blocks(id));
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
      console.log(`📞 Buying a local number for ${SHOP.city}…`);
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
