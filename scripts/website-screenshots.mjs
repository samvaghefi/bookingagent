// Screenshots of the Fade Room demo dashboard for the website's Features page (2x, WebP + PNG preview).
// Usage: DEMO_PASSWORD=... node scripts/website-screenshots.mjs <outDir> [name ...]
//   or, against a local server (node server/index.js) with a session token instead of the password:
//   BASE=http://localhost:3000 TOKEN=<dashboard JWT> LINE_TOKEN=<walk-in token> node scripts/website-screenshots.mjs <outDir>
// Re-seed first so dates are fresh: node scripts/create-demo-account.js --shop fade-room --reset-data --walk-ins-now
// (it prints the place-in-line link of a walk-in: LINE_TOKEN is the part after /line/).
// The walk-in texts image is not a real screen: render scripts/website-walkin-texts.html at 390x844, 2x.
// Then copy the .webp files you want into bimblyai-website/assets/dashboard/ and update their width/height in features.html.
import path from 'node:path';
import puppeteer from 'puppeteer';

const OUT = process.argv[2];
const ONLY = process.argv.slice(3);
const BASE = process.env.BASE || 'https://dashboard.bimblyai.com';
const LOCAL = BASE !== 'https://dashboard.bimblyai.com';
// Customer pages: book.bimblyai.com/<slug>, /q/<id>, /line/<token> live; /book/<slug> etc. on a local server
const BOOK = LOCAL ? BASE + '/book/fade-room' : 'https://book.bimblyai.com/fade-room';
const CUSTOMER = LOCAL ? BASE : 'https://book.bimblyai.com';
const FADE_ROOM_ID = 'e98c734f-79b2-4767-a919-671d788317b1';
const SIDEBAR = 248;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// name, width, height (CSS px of the final image), url, mode, action
//  mode 'full'  = whole viewport (with sidebar)
//  mode 'main'  = viewport widened by the sidebar, then the sidebar is cropped off
//  mode 'card'  = just the element matched by action.card, with a margin
const SHOTS = [
  ['app-home', 1440, 900, '#/home', 'full'],
  ['phone-home', 390, 844, '#/home', 'full', { mobile: true }],
  // 1440 wide: with payments on, the table has a Payment column and would scroll sideways at 1280
  ['bookings', 1440, 820, '#/bookings', 'full'],
  ['booking-actions', 1440, 820, '#/bookings', 'full', { click: /^Actions/ }],
  ['booking-edit', 1440, 900, '#/bookings', 'full', { click: /^Actions/, then: /^Edit time, length or services/ }],
  ['calendar', 880, 1330, '#/settings/calendar', 'main'],
  ['services', 880, 1100, '#/settings/services', 'main'],
  ['team', 880, 900, '#/settings/team', 'main'],
  ['booking-page', 880, 760, '#/settings/booking', 'main'],
  // hide: the demo's sandbox "Test mode" banner (real shops never see it)
  ['payments', 880, 1290, '#/settings/payments', 'main', { hide: '.notice' }],
  ['walk-ins', 1440, 640, '#/queue', 'full'],
  ['client-profile', 1040, 900, '#/clients', 'full', { click: /^Marcus Reid$/, sel: 'a, button, td, span' }],
  ['public-booking', 390, 844, BOOK, 'full', { mobile: true }],
  ['public-booking-pay', 390, 844, BOOK, 'full', { mobile: true, bookToConfirm: true }],
  ['walkin-checkin', 390, 844, `${CUSTOMER}/q/${FADE_ROOM_ID}`, 'full', { mobile: true }],
  ['place-in-line', 390, 844, `${CUSTOMER}/line/${process.env.LINE_TOKEN || 'missing-LINE_TOKEN'}`, 'full', { mobile: true }],
  ['setup-1', 664, 900, '#/onboarding', 'card', { card: '.onboarding-card' }],
  ['setup-2', 664, 900, '#/onboarding', 'card', { card: '.onboarding-card', steps: 1 }],
  ['setup-3', 664, 900, '#/onboarding', 'card', { card: '.onboarding-card', steps: 2 }],
  ['setup-4', 664, 900, '#/onboarding', 'card', { card: '.onboarding-card', steps: 3 }],
];

async function clickText(page, selector, re) {
  for (const h of await page.$$(selector)) {
    const t = await page.evaluate(el => (el.innerText || el.textContent || '').trim(), h);
    if (re.test(t)) { await h.click(); return true; }
  }
  return false;
}

const browser = await puppeteer.launch({ headless: 'new' });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });
// Customer pages (booking page, walk-in check-in, place in line) need no sign-in
const CUSTOMER_ONLY = ONLY.length > 0 && ONLY.every(n => ['public-booking', 'public-booking-pay', 'walkin-checkin', 'place-in-line'].includes(n));
if (CUSTOMER_ONLY) {
  // no sign-in
} else if (process.env.TOKEN) {
  await page.goto(`${BASE}/dashboard/?token=${process.env.TOKEN}`, { waitUntil: 'networkidle2' });
} else {
  await page.goto(BASE + '/login', { waitUntil: 'networkidle2' });
  await page.type('#email', 'faderoom@bimblyai.com');
  await page.type('#password', process.env.DEMO_PASSWORD);
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }), page.click('#login-btn')]);
}
const DASH = LOCAL ? BASE + '/dashboard/' : BASE + '/';

// Booking page → the Review step with "Pay now / Pay at the shop": first service,
// the first day with open times, the first open time, made-up customer details.
async function bookToConfirm(page) {
  await page.click('.service-card'); await sleep(300);
  await page.click('#s1Next'); await sleep(1200);
  // the calendar redraws on every click, so look the days up again each time
  const days = (await page.$$('.cal-day:not(:disabled)')).length;
  for (let i = 0; i < days; i++) {
    await page.evaluate(n => document.querySelectorAll('.cal-day:not(:disabled)')[n].click(), i);
    await sleep(1200);
    if (await page.$('.slot-btn:not(.unavailable)')) {
      await page.evaluate(() => document.querySelector('.slot-btn:not(.unavailable)').click());
      break;
    }
  }
  await sleep(300);
  await page.click('#s2Next'); await sleep(600);
  await page.type('#custName', 'Jordan Lee');
  await page.type('#custPhone', '416 555 0142');
  await clickText(page, 'button', /^Review booking/); await sleep(1200);
}

for (const [name, w, h, url, mode, opt = {}] of SHOTS) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  const vw = mode === 'main' ? w + SIDEBAR : mode === 'card' ? 1100 : w;
  await page.setViewport({ width: vw, height: mode === 'card' ? 1400 : h, deviceScaleFactor: 2, isMobile: !!opt.mobile, hasTouch: !!opt.mobile });
  await page.goto(url.startsWith('http') ? url : DASH + url, { waitUntil: 'networkidle2' });
  await page.reload({ waitUntil: 'networkidle2' }); // fresh state for each shot (wizard starts at step 1)
  await sleep(1500);
  for (let i = 0; i < (opt.steps || 0); i++) { await clickText(page, 'button', /^Continue/); await sleep(700); }
  if (opt.hide) { await page.evaluate(sel => document.querySelectorAll(sel).forEach(el => { el.style.display = 'none'; }), opt.hide); await sleep(300); }
  if (opt.bookToConfirm) await bookToConfirm(page);
  if (opt.click) { await clickText(page, opt.sel || 'button', opt.click); await sleep(900); }
  if (opt.then) { await clickText(page, '[role=menuitem], button', opt.then); await sleep(900); }

  let clip;
  if (mode === 'main') clip = { x: SIDEBAR, y: 0, width: w, height: h };
  if (mode === 'card') {
    const box = await (await page.$(opt.card)).boundingBox();
    const m = 32;
    clip = { x: Math.max(0, box.x - m), y: Math.max(0, box.y - m), width: box.width + 2 * m, height: box.height + 2 * m };
  }
  for (const type of ['png', 'webp']) {
    await page.screenshot({ path: path.join(OUT, `${name}.${type}`), type, ...(type === 'webp' ? { quality: 82 } : {}), ...(clip ? { clip } : {}) });
  }
  console.log('saved', name, clip ? `${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)}` : `${w * 2}x${h * 2}`);
}
await browser.close();
