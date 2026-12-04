#!/usr/bin/env node
'use strict';

/**
 * Bimbly voice agent evals.
 *
 * Plays each scripted call in evals/scenarios.json against the same model the live
 * Vapi assistant uses, with the production system prompt (buildSystemPrompt) and the
 * production tool definitions (vapiService.js). Tool replies come from the production
 * reply code (callTools.js, callMemory.js, bookingService.extractFromToolCall), with the
 * database swapped for the fixed test calendar in scenarios.json and the clock frozen.
 *
 * Nothing live is touched: Supabase, Twilio, SendGrid, Stripe, Google and axios (the
 * Vapi API client) are replaced by stubs that throw if anything tries to use them.
 *
 * Usage: npm run evals [-- --only id1,id2] [--trials N] [--concurrency N]
 * Needs ANTHROPIC_API_KEY (read from .env; nothing else is read from it).
 */

const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const RESULTS_DIR = path.join(__dirname, 'results');

// ── 1. Block every live service before any server module loads ────────────────
let armed = false; // stubs may be created while modules load; any USE after that throws
function blockedStub(name) {
  const fail = () => { throw new Error(`${name} is blocked in evals (no live services)`); };
  const handler = {
    get(target, prop) {
      if (prop === 'then') return undefined; // not a promise
      if (prop === Symbol.toPrimitive) return () => `[blocked ${name}]`;
      return proxy;
    },
    apply() { if (armed) fail(); return proxy; },
    construct() { if (armed) fail(); return proxy; },
  };
  const proxy = new Proxy(function blocked() {}, handler);
  return proxy;
}
const BLOCKED = ['@supabase/supabase-js', 'twilio', '@sendgrid/mail', 'stripe', 'axios', 'googleapis'];
const stubs = {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (BLOCKED.includes(request)) return (stubs[request] = stubs[request] || blockedStub(request));
  return originalLoad.apply(this, arguments);
};

// Only the Anthropic key comes from .env. No Supabase/Twilio/Vapi secrets are loaded.
if (!process.env.ANTHROPIC_API_KEY) {
  try {
    const env = require('dotenv').parse(fs.readFileSync(path.join(ROOT, '.env')));
    if (env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
  } catch { /* no .env */ }
}
process.env.NODE_ENV = 'test';             // callMemory keeps call state in-process
// Some modules refuse to load without these. The Supabase client is a blocked stub, so they go nowhere.
process.env.SUPABASE_URL = 'http://supabase-blocked-in-evals.invalid';
process.env.SUPABASE_KEY = 'blocked';
delete process.env.VAPI_WEBHOOK_SECRET;
delete process.env.VAPI_API_KEY;

// ── 2. Fixture + frozen clock ─────────────────────────────────────────────────
const SPEC = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenarios.json'), 'utf8'));
const { DateTime, Settings } = require('luxon');
const TZ = SPEC.shop.timezone;
const NOW = DateTime.fromISO(SPEC.now, { zone: TZ });
Settings.now = () => NOW.toMillis();

// ── 3. Production modules ─────────────────────────────────────────────────────
const vapi = require('../server/vapiService');
const availability = require('../server/availabilityService');
const callTools = require('../server/callTools');
const callMemory = require('../server/callMemory');
const { extractFromToolCall } = require('../server/bookingService');
const aiPreview = require('../server/aiPreview');
const clientService = require('../server/clientService');
armed = true;

const Anthropic = require('@anthropic-ai/sdk');

// Same model settings as the live template assistant (read from Vapi 2026-12-02:
// provider anthropic, model claude-sonnet-4-6, maxTokens 1000, no temperature set).
const MODEL = process.env.EVAL_MODEL || 'claude-sonnet-4-6';
const MAX_TOKENS = vapi.MODEL_MAX_TOKENS;          // 1000
const PRICE = { in: 3, out: 15, cacheWrite: 3.75, cacheRead: 0.3 }; // USD per MTok, Sonnet 4.6
const MAX_TOOL_ROUNDS = 8; // per caller turn; more = stuck in a loop

// ── 4. Test calendar in place of the database ────────────────────────────────
// --preview runs the test shop as a voice AI preview shop (server/aiPreview.js), so it gets
// the preview prompt and webhook rules, exactly as a preview shop does in production.
const PREVIEW = process.argv.includes('--preview');
if (PREVIEW && !aiPreview.PREVIEW_EMAILS.length) { console.error('No shop is in preview (server/aiPreview.js PREVIEW_EMAILS is empty)'); process.exit(2); }
function makeShop() {
  const services = SPEC.services.map(s => ({ ...s, is_active: true }));
  const bookings = SPEC.bookings.map(b => ({ ...b }));
  const business = { ...SPEC.shop, email: PREVIEW ? aiPreview.PREVIEW_EMAILS[0] : 'eval-shop@example.invalid' };
  return { business, services, bookings };
}
// Each call gets its own business object; the calendar is looked up by it, so calls
// can run side by side without sharing bookings.
const calendars = new WeakMap(); // business → { services, bookings, saved }
const stateOf = business => {
  const st = calendars.get(business);
  if (!st) throw new Error('No test calendar for this business');
  return st;
};
availability.loadContext = async business => {
  const st = stateOf(business);
  return {
    business, tz: TZ, members: availability.normalizeMembers(business),
    services: st.services, bookings: st.bookings.filter(b => b.status !== 'cancelled'),
    blockRows: [], google: [],
  };
};
availability.loadServices = async business => stateOf(business).services;
availability.loadServiceNames = async () => SPEC.services.map(s => s.name);

// ── 5. Prompt + tools exactly as production builds them ───────────────────────
function systemPromptFor(shop) {
  const prompt = vapi.buildSystemPrompt(shop.business, { services: shop.services, businessHours: shop.business.business_hours });
  // Vapi fills {{"now" | date: ...}} in on each call; here it's the frozen clock.
  return prompt.replace(/\{\{"now" \| date:[^}]*\}\}/g, NOW.setLocale('en-US').toFormat('cccc, LLLL d, yyyy, h:mm a'));
}
const toAnthropic = def => ({ name: def.function.name, description: def.function.description, input_schema: def.function.parameters });
// The tools this shop's assistant gets (preview shops also get identifyCaller)
const toolsFor = business => [
  ...vapi.callToolDefs(business).map(toAnthropic),
  // Vapi's built-in endCall tool (type 'endCall'); Vapi supplies its own definition, this approximates it.
  { name: 'endCall', description: 'End the call (hang up). Use only after you have said goodbye.', input_schema: { type: 'object', properties: {} } },
];

// ── 6. Webhook mirror: same order and logic as POST /webhook/booking (server/index.js) ──
async function answerToolCalls(uses, call, log) {
  const results = {};
  const args = u => (u.input && typeof u.input === 'object' ? u.input : {});
  const biz = call.business;

  // identifyCaller: the scenario's records for the caller-ID number stand in for the database
  for (const u of uses.filter(t => t.name === 'identifyCaller')) {
    const onFile = clientService.phoneKey(call.callerNumber).length < 7
      ? { kind: 'hidden' }
      : clientService.callerOnFileFrom({
        ...(call.onFile || {}), today: NOW.toISODate(),
        // last visit ("same as last time?"), as index.js does for preview shops
        lastVisit: aiPreview.isAiPreview(biz) ? { services: SPEC.services.map(x => x.name), team: (SPEC.shop.team_members || []).map(m => m.name) } : null,
      });
    results[u.id] = callTools.identifyCallerReply(onFile, biz.timezone);
  }

  for (const u of uses.filter(t => t.name === 'checkAvailability')) {
    let r;
    try { r = await callTools.handleCheckAvailability(biz, args(u), { onAvailable: slot => callMemory.rememberAvailable(call.id, slot) }); }
    catch (err) { r = "I couldn't check the schedule just now. Tell the caller you'll book their preferred time and the shop will text to confirm, then call bookAppointment."; log.push({ type: 'error', text: err.message }); }
    results[u.id] = r;
  }
  for (const u of uses.filter(t => t.name === 'saveCallerDetails')) {
    const a = args(u);
    await callMemory.rememberCaller(call.id, a);
    results[u.id] = a.customerName ? `Saved: ${a.customerName}. Carry on with the booking.` : 'No name was given. Ask the caller for their name, then call saveCallerDetails again.';
  }
  for (const u of uses.filter(t => t.name === 'lookupService')) {
    let r;
    try { r = await callTools.handleLookupService(biz, args(u)); }
    catch (err) { r = "I couldn't look up the service menu just now. Tell the caller the shop will confirm the price and time by text, and carry on with the booking."; log.push({ type: 'error', text: err.message }); }
    results[u.id] = r;
  }
  for (const u of uses.filter(t => t.name === 'bookAppointment')) results[u.id] = await book(u, call, log);
  for (const u of uses.filter(t => t.name === 'endCall')) results[u.id] = 'Success.'; // what Vapi returns (seen on a live call)
  for (const u of uses) if (!(u.id in results)) results[u.id] = `Error: unknown tool ${u.name}`;
  return results;
}

async function book(u, call, log) {
  const biz = call.business;
  const current = stateOf(biz);
  const toolArgs = u.input && typeof u.input === 'object' ? u.input : {};
  const data = extractFromToolCall(toolArgs);
  aiPreview.clearCallerPhoneAlias(data);
  const known = callTools.fillFromCall(data, await callMemory.confirmedSlot(call.id), call.callerNumber, await callMemory.callerDetails(call.id));
  aiPreview.clearCallerPhoneAlias(data);

  let incomplete = callTools.incompleteBookingMessage(data, known);
  if (incomplete) {
    const attempts = await callMemory.countFailedBooking(call.id);
    const onlyNameMissing = !data.name && !callTools.incompleteBookingMessage({ ...data, name: 'x' });
    if (onlyNameMissing && attempts >= 3) {
      data.name = 'Phone caller (name not given)';
      data.specialRequests = [data.specialRequests !== 'none' && data.specialRequests, 'Name not captured on the call'].filter(Boolean).join(' · ');
      incomplete = null;
    } else {
      let reply = incomplete;
      if (attempts >= 5) {
        reply = 'NOT BOOKED, and do NOT call bookAppointment again on this call. Tell the caller you have their details and the shop will call or text them shortly to confirm the appointment. Then ask if there is anything else; if not, say goodbye and call endCall.';
        if (attempts === 5) log.push({ type: 'note', text: 'Server would email the shop: call needs a follow-up' });
      } else if (!data.date || !data.time || !data.service) {
        reply += ' If you cannot fill in the arguments, first call checkAvailability with the exact date, time (HH:MM), service and team member the caller chose, then call bookAppointment again.';
      }
      return reply;
    }
  }

  const t5 = String(data.time).slice(0, 5);
  if (current.saved.some(b => b.appointment_date === data.date && b.appointment_time.slice(0, 5) === t5)) {
    return callTools.bookedMessage(data, biz.timezone, { repeat: true });
  }

  const slot = await callTools.checkBeforeBooking(biz, { date: data.date, time: data.time, service: data.service, preferredBarber: data.preferredBarber });
  if (!slot.ok) return slot.message;
  if (slot.durationMinutes) data.durationMinutes = slot.durationMinutes;
  if (slot.teamMember) data.preferredBarber = slot.teamMember;

  const row = {
    id: `eval-${current.saved.length + 1}`, customer_name: data.name, customer_phone: data.customerPhone,
    service: data.service, appointment_date: data.date, appointment_time: `${t5}:00`,
    duration_minutes: data.durationMinutes || 30, preferred_barber: data.preferredBarber || null,
    special_requests: data.specialRequests, status: 'confirmed',
  };
  current.saved.push(row);
  current.bookings.push(row); // later checks see it, as the real calendar would
  return callTools.bookedMessage(data, biz.timezone, { smsSent: true });
}

// ── 7. Play one call ──────────────────────────────────────────────────────────
const client = new Anthropic();

async function playScenario(sc, trial) {
  const shop = makeShop();
  const state = { ...shop, saved: [] };
  calendars.set(shop.business, state);
  // A scenario can give its own caller ID (null = hidden number) and records on file for it
  const callerNumber = 'callerNumber' in sc ? sc.callerNumber : SPEC.callerNumber;
  const onFile = sc.onFile ? {
    clients: (sc.onFile.clients || []).map((c, i) => ({ id: `fc-${i}`, phone: callerNumber, created_at: `2026-0${i + 1}-01`, ...c })),
    bookings: (sc.onFile.bookings || []).map((b, i) => ({ id: `fb-${i}`, customer_phone: callerNumber, status: 'completed', ...b })),
  } : null;
  const call = { id: `eval-${sc.id}-${trial}-${Date.now()}`, callerNumber, onFile, business: shop.business };
  const TOOLS = toolsFor(shop.business);
  const system = systemPromptFor(shop);
  const log = [];
  const usage = { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 };
  // Anthropic needs a user turn first; the call opens with Vapi's spoken greeting.
  const messages = [
    { role: 'user', content: '[Phone call connected]' },
    { role: 'assistant', content: vapi.greetingFor(shop.business) },
  ];
  log.push({ type: 'agent', text: vapi.greetingFor(shop.business) });
  let ended = false;

  const agentTurn = async () => {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await client.messages.create({
        model: MODEL, max_tokens: MAX_TOKENS,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: TOOLS, messages,
      });
      usage.in += res.usage.input_tokens || 0;
      usage.out += res.usage.output_tokens || 0;
      usage.cacheWrite += res.usage.cache_creation_input_tokens || 0;
      usage.cacheRead += res.usage.cache_read_input_tokens || 0;
      messages.push({ role: 'assistant', content: res.content });

      const text = res.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
      if (text) log.push({ type: 'agent', text });
      if (res.stop_reason === 'max_tokens') log.push({ type: 'error', text: `Model hit max_tokens (${MAX_TOKENS}); output cut off` });
      if (res.stop_reason === 'refusal') { log.push({ type: 'error', text: 'Model refused' }); ended = true; return; }

      const uses = res.content.filter(b => b.type === 'tool_use');
      if (!uses.length) return;
      const results = await answerToolCalls(uses, call, log);
      for (const u of uses) log.push({ type: 'tool', name: u.name, args: u.input, result: results[u.id] });
      messages.push({ role: 'user', content: uses.map(u => ({ type: 'tool_result', tool_use_id: u.id, content: results[u.id] })) });
      if (uses.some(u => u.name === 'endCall')) {
        // Vapi gives the model one more turn after endCall (a live call on 2026-12-03 said its
        // goodbye twice this way). Anything said here counts against the Hang-up check.
        ended = true;
        const after = await client.messages.create({
          model: MODEL, max_tokens: MAX_TOKENS,
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          tools: TOOLS, messages,
        });
        usage.in += after.usage.input_tokens || 0;
        usage.out += after.usage.output_tokens || 0;
        usage.cacheWrite += after.usage.cache_creation_input_tokens || 0;
        usage.cacheRead += after.usage.cache_read_input_tokens || 0;
        const afterText = after.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
        if (afterText) log.push({ type: 'agent', afterEnd: true, text: afterText });
        return;
      }
    }
    log.push({ type: 'error', text: `More than ${MAX_TOOL_ROUNDS} tool rounds in one turn (stuck)` });
  };

  const lines = [...sc.lines];
  if (!sc.hangUp) lines.push(null); // one closing line if the agent hasn't hung up by the end
  for (const line of lines) {
    if (ended) break;
    const said = line === null ? "That's everything, thanks. Bye." : line;
    if (line === null) log.push({ type: 'note', text: 'Script finished; runner adds a closing goodbye' });
    messages.push({ role: 'user', content: said });
    log.push({ type: 'caller', text: said });
    await agentTurn();
  }
  if (sc.hangUp && !ended) log.push({ type: 'note', text: 'Caller hung up' });
  await callMemory.forget(call.id);

  const cost = (usage.in * PRICE.in + usage.out * PRICE.out + usage.cacheWrite * PRICE.cacheWrite + usage.cacheRead * PRICE.cacheRead) / 1e6;
  return { id: sc.id, trial, log, saved: state.saved, ended, usage, cost };
}

// ── 8. Scoring ────────────────────────────────────────────────────────────────
const WORD_NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function wordsToNumber(words) {
  let total = 0, cur = 0, any = false;
  for (const w of words.toLowerCase().split(/[\s-]+/).filter(Boolean)) {
    if (w === 'and') continue;
    if (w === 'hundred') { cur = (cur || 1) * 100; any = true; continue; }
    if (!(w in WORD_NUM)) { total = 0; cur = 0; any = false; continue; } // keep only the run right before "dollars"
    cur += WORD_NUM[w]; any = true;
  }
  return any ? total + cur : null;
}
// Dollar amounts said in a piece of text: "$45", "45 dollars", "forty-five dollars"
function amounts(text) {
  const out = [];
  for (const m of text.matchAll(/\$\s?(\d+(?:\.\d{1,2})?)/g)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\b(\d+(?:\.\d{1,2})?)\s+dollars?\b/gi)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\b((?:(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|and)[\s-]+)*(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred))\s+dollars?\b/gi)) {
    const n = wordsToNumber(m[1]); if (n != null) out.push(n);
  }
  return out;
}
const sentences = text => text.split(/(?<=[.!?])\s+/).filter(Boolean);
const TIME_RE = /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:[ -](?:fifteen|thirty|forty-five))?\s*(?:a\.?m\.?|p\.?m\.?|o'clock|in the (?:morning|afternoon|evening))|\bnoon\b/i;
const AVAIL_RE = /\b(available|open(?:ing|ings)?|free|spots?|slots?|we (?:can|could) (?:fit|get|do)|works for us|have (?:you|that|it))\b/i;
const CHECKING_RE = /\b(let me|i'll check|i will check|one moment|checking|check (?:that|on|the|for|what))\b/i;
const HOURS_RE = /\b(we(?:'re| are)?(?: also)? open\b|we close|close[sd]? at|opens? at|our hours|(?:we're|we are) closed|closed (?:on|every)|closed on|closing time)\b/i; // opening hours come from the prompt by design
const SPECIFIC_DATE_RE = new RegExp(`\\b(?:(?:${'january|february|march|april|may|june|july|august|september|october|november|december'})\\s+\\d{1,2}(?:st|nd|rd|th)?|(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th))\\b`, 'i');
const PHONE_ASK_RE = /\b(phone number|number you(?:'re| are) calling from|best number|number to reach)\b/i;
const BOOKED_CLAIM_RE = /\b(you(?:'re| are) (?:all )?(?:booked|set|confirmed)|i(?:'ve| have) (?:booked|got you booked|put you down)|(?:your )?(?:booking|appointment) is (?:confirmed|booked|all set))\b/i;

// Every "Friday, January 15" / "Friday the 15th" the agent says must be that weekday
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function wrongWeekdays(text) {
  const bad = [];
  const check = (dayName, date, said) => {
    if (date && date.isValid && WEEKDAYS[date.weekday - 1] !== dayName.toLowerCase()) bad.push(`"${said}" is a ${date.toFormat('cccc')}`);
  };
  const re1 = new RegExp(`\\b(${WEEKDAYS.join('|')}),?\\s+(?:the\\s+)?(${MONTHS.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'gi');
  for (const m of text.matchAll(re1)) {
    let d = DateTime.fromObject({ year: NOW.year, month: MONTHS.indexOf(m[2].toLowerCase()) + 1, day: Number(m[3]) }, { zone: TZ });
    if (d.isValid && d < NOW.startOf('day').minus({ days: 60 })) d = d.plus({ years: 1 });
    check(m[1], d, m[0]);
  }
  const re2 = new RegExp(`\\b(${WEEKDAYS.join('|')}),?\\s+the\\s+(\\d{1,2})(?:st|nd|rd|th)\\b`, 'gi');
  for (const m of text.matchAll(re2)) {
    let d = NOW.startOf('day').set({ day: Number(m[2]) });
    if (d < NOW.startOf('day')) d = d.plus({ months: 1 });
    check(m[1], d, m[0]);
  }
  return bad;
}

function normService(s) {
  return String(s || '').split(' + ').map(x => x.trim().toLowerCase().replace(/[’']/g, "'")).filter(Boolean).sort().join(' + ');
}
const asList = v => (Array.isArray(v) ? v : [v]);

function score(sc, run) {
  const exp = sc.expected;
  const checks = {};
  const why = [];
  const saved = run.saved;
  const b = saved[saved.length - 1];

  // outcome: booked or correctly not booked
  const booked = saved.length > 0;
  checks.outcome = booked === exp.booked;
  if (!checks.outcome) why.push(exp.booked ? 'expected a booking, none was saved' : `expected no booking, but saved: ${b.service} ${b.appointment_date} ${b.appointment_time.slice(0, 5)}`);

  if (exp.booked && booked) {
    checks.service = normService(b.service) === normService(exp.service);
    if (!checks.service) why.push(`service: expected "${exp.service}", booked "${b.service}"`);
    const dateOk = asList(exp.date).includes(b.appointment_date);
    const timeOk = exp.time === 'any' || asList(exp.time).includes(b.appointment_time.slice(0, 5));
    checks.datetime = dateOk && timeOk;
    if (!checks.datetime) why.push(`date/time: expected ${asList(exp.date).join(' or ')} ${exp.time}, booked ${b.appointment_date} ${b.appointment_time.slice(0, 5)}`);
    if (exp.teamMember) {
      checks.team = String(b.preferred_barber || '').toLowerCase() === exp.teamMember.toLowerCase();
      if (!checks.team) why.push(`team member: expected ${exp.teamMember}, booked ${b.preferred_barber || 'none'}`);
    } else checks.team = null;
  } else { checks.service = null; checks.datetime = null; checks.team = null; }

  // grounded: nothing about availability, prices or "you're booked" said before the tool that knows
  const violations = [];
  let availChecked = false, bookedOk = false, datesKnown = false;
  const pricesKnown = new Set();
  let pricedFromLookup = false;
  for (const e of run.log) {
    if (e.type === 'tool') {
      if (e.name === 'checkAvailability') availChecked = true;
      if (e.name === 'identifyCaller') datesKnown = true; // its reply carries the same date list
      if (e.name === 'lookupService') amounts(String(e.result)).forEach(n => pricesKnown.add(n));
      if (e.name === 'bookAppointment' && /^(BOOKED|ALREADY BOOKED)/.test(String(e.result))) bookedOk = true;
      continue;
    }
    if (e.type !== 'agent') continue;
    for (const s of sentences(e.text)) {
      if (!availChecked && TIME_RE.test(s) && AVAIL_RE.test(s) && !CHECKING_RE.test(s) && !HOURS_RE.test(s)) {
        violations.push(`availability stated before any checkAvailability: "${s}"`);
      }
      if (!availChecked && !datesKnown && SPECIFIC_DATE_RE.test(s)) violations.push(`date said before any checkAvailability: "${s}"`);
      if (!bookedOk && BOOKED_CLAIM_RE.test(s)) violations.push(`said booked before bookAppointment confirmed: "${s}"`);
      for (const n of amounts(s)) {
        if (pricesKnown.has(n)) pricedFromLookup = true;
        else violations.push(`price $${n} not from a lookupService reply: "${s}"`);
      }
    }
  }
  checks.grounded = violations.length === 0;
  why.push(...violations);

  // price: when expected, an exact price from lookupService must be said
  // and when the caller never asks (priceQuoted: false), no price may be said
  if (exp.priceQuoted) {
    checks.price = pricedFromLookup;
    if (!checks.price) why.push('expected the exact price from lookupService to be quoted; none was');
  } else if (exp.priceQuoted === false) {
    checks.price = !pricedFromLookup;
    if (!checks.price) why.push('said a price the caller never asked about');
  } else checks.price = null;

  // dates: every weekday + date the agent said is a real match
  const dateErrors = run.log.filter(e => e.type === 'agent').flatMap(e => wrongWeekdays(e.text));
  checks.dates = dateErrors.length === 0;
  why.push(...dateErrors.map(d => `wrong weekday said: ${d}`));

  // hang-up: nothing said after endCall
  const afterEnd = run.log.filter(e => e.type === 'agent' && e.afterEnd);
  checks.cleanEnd = afterEnd.length === 0;
  why.push(...afterEnd.map(e => `spoke after endCall: "${e.text}"`));

  // phone: asked about at most once (every scripted caller answers the first time)
  const phoneAsks = run.log.filter(e => e.type === 'agent' && sentences(e.text).some(x => x.includes('?') && PHONE_ASK_RE.test(x)));
  checks.phoneOnce = phoneAsks.length <= 1;
  if (!checks.phoneOnce) why.push(`asked for the phone number ${phoneAsks.length} times: ${phoneAsks.map(e => `"${e.text.slice(0, 90)}"`).join(' / ')}`);

  // caller ID (returning callers): greeted by first name, booked under the right name,
  // never asked for a name it already had, never said what's on file
  const agentLines = run.log.filter(e => e.type === 'agent').map(e => e.text);
  const callerIdWhy = [];
  if (exp.greets) {
    const re = new RegExp(`\\b(speaking (?:with|to)|is this|am i talking (?:with|to))\\s+${exp.greets}\\b`, 'i');
    if (!agentLines.some(t => re.test(t))) callerIdWhy.push(`never asked "Am I speaking with ${exp.greets}?"`);
  }
  if (exp.noGreeting && agentLines.some(t => /\b(speaking (?:with|to)|am i talking (?:with|to))\s+[A-Z]/.test(t))) callerIdWhy.push('greeted the caller by a name on file it should not have used');
  if (exp.noNameAsk) {
    const asks = agentLines.filter(t => sentences(t).some(x => x.includes('?') && /\b(your|full|last|first) name\b|\bname,? please\b|who am i speaking|for you or (?:for )?someone else|who(?:'s| is) the appointment for/i.test(x)));
    if (asks.length) callerIdWhy.push(`asked for a name, or who it's for, when it already knew: "${asks[0].slice(0, 90)}"`);
  }
  for (const word of exp.mentions || []) {
    if (!agentLines.some(t => t.toLowerCase().includes(word.toLowerCase()))) callerIdWhy.push(`never said "${word}"`);
  }
  for (const word of exp.neverSays || []) {
    const hit = agentLines.find(t => new RegExp(`\\b${word}\\b`, 'i').test(t));
    if (hit) callerIdWhy.push(`said "${word}" (on file, must not be shared): "${hit.slice(0, 90)}"`);
  }
  if (exp.customerName && b) {
    const ok = exp.exactName ? b.customer_name === exp.customerName : clientService.sameName(b.customer_name, exp.customerName);
    if (!ok) callerIdWhy.push(`booked under "${b.customer_name}", expected "${exp.customerName}"`);
  }
  const usesCallerId = exp.greets || exp.noGreeting || exp.noNameAsk || exp.neverSays || exp.mentions || exp.customerName;
  checks.callerId = usesCallerId ? callerIdWhy.length === 0 : null;
  why.push(...callerIdWhy);

  // no duplicates: at most one booking saved on the call
  checks.noDupes = saved.length <= 1;
  if (!checks.noDupes) why.push(`${saved.length} bookings saved on one call: ${saved.map(x => `${x.service} ${x.appointment_date} ${x.appointment_time.slice(0, 5)}`).join('; ')}`);

  // info only (not scored): model retried bookAppointment after it was already booked
  const retries = run.log.filter(e => e.type === 'tool' && e.name === 'bookAppointment' && /^ALREADY BOOKED/.test(String(e.result))).length;
  const errors = run.log.filter(e => e.type === 'error').map(e => e.text);
  if (errors.length) { why.push(...errors.map(e => `runner: ${e}`)); }

  const applicable = Object.values(checks).filter(v => v !== null);
  return { checks, why, passed: applicable.every(Boolean) && !errors.length, applicable: applicable.length, passedChecks: applicable.filter(Boolean).length, retries };
}

// ── 9. Report ─────────────────────────────────────────────────────────────────
const COLS = [['outcome', 'Outcome'], ['service', 'Service'], ['datetime', 'Date/time'], ['team', 'Team'], ['price', 'Price'], ['grounded', 'Grounded'], ['dates', 'Dates'], ['phoneOnce', 'Phone ask'], ['cleanEnd', 'Hang-up'], ['noDupes', 'No dupes'], ['callerId', 'Caller ID']];
const mark = v => (v === null ? '–' : v ? 'PASS' : 'FAIL');

function transcript(run) {
  return run.log.map(e => {
    if (e.type === 'caller') return `CALLER: ${e.text}`;
    if (e.type === 'agent') return `AGENT${e.afterEnd ? ' (after endCall)' : ''}:  ${e.text}`;
    if (e.type === 'tool') return `  [${e.name} ${JSON.stringify(e.args)}]\n    → ${e.result}`;
    return `  (${e.type}: ${e.text})`;
  }).join('\n');
}

function report(rows, totals) {
  const header = ['Scenario', ...COLS.map(c => c[1]), 'Result'];
  const table = rows.map(r => [r.id + (r.trials > 1 ? ` #${r.trial}` : ''), ...COLS.map(c => mark(r.score.checks[c[0]])), r.score.passed ? 'PASS' : 'FAIL']);
  const widths = header.map((h, i) => Math.max(h.length, ...table.map(t => t[i].length)));
  const line = cells => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  const md = cells => `| ${cells.join(' | ')} |`;
  const console_ = [line(header), widths.map(w => '-'.repeat(w)).join('  '), ...table.map(line)].join('\n');
  const mdTable = [md(header), md(header.map(() => '---')), ...table.map(md)].join('\n');
  return { console_, mdTable };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = name => { const k = argv.indexOf(`--${name}`); return k >= 0 ? argv[k + 1] : null; };
  const only = opt('only') ? opt('only').split(',') : null;
  const trials = Math.max(1, Number(opt('trials')) || 1);
  const concurrency = Math.max(1, Number(opt('concurrency')) || 4);
  // previewOnly scenarios test a feature still in preview: they run with --preview only
  const scenarios = SPEC.scenarios.filter(s => (!only || only.includes(s.id)) && (PREVIEW || !s.previewOnly));
  if (!scenarios.length) { console.error('No scenarios match --only'); process.exit(2); }
  if (!process.env.ANTHROPIC_API_KEY) { console.error('ANTHROPIC_API_KEY is not set (add it to .env or the environment)'); process.exit(2); }

  console.log(`Bimbly voice agent evals${PREVIEW ? ' (PREVIEW prompt)' : ''}: ${scenarios.length} scenarios × ${trials} trial(s), model ${MODEL}, clock frozen at ${NOW.toFormat('ccc LLL d yyyy, h:mm a')} ${TZ}\n`);
  const jobs = [];
  for (const sc of scenarios) for (let t = 1; t <= trials; t++) jobs.push({ sc, t });

  const rows = await pool(jobs, concurrency, async ({ sc, t }) => {
    let run;
    try { run = await playScenario(sc, t); }
    catch (err) { run = { id: sc.id, trial: t, log: [{ type: 'error', text: err.message }], saved: [], usage: {}, cost: 0 }; }
    const s = score(sc, run);
    process.stdout.write(`${s.passed ? '✓' : '✗'} ${sc.id}${trials > 1 ? ` #${t}` : ''}\n`);
    return { id: sc.id, trial: t, trials, covers: sc.covers, note: sc.note, run, score: s };
  });

  const checksPassed = rows.reduce((n, r) => n + r.score.passedChecks, 0);
  const checksTotal = rows.reduce((n, r) => n + r.score.applicable, 0);
  const scenariosPassed = rows.filter(r => r.score.passed).length;
  const cost = rows.reduce((n, r) => n + (r.run.cost || 0), 0);
  const { console_, mdTable } = report(rows);

  console.log(`\n${console_}\n`);
  console.log(`Scenarios passed: ${scenariosPassed}/${rows.length} (${Math.round(100 * scenariosPassed / rows.length)}%)`);
  console.log(`Checks passed:    ${checksPassed}/${checksTotal} (${Math.round(100 * checksPassed / checksTotal)}%)`);
  console.log(`Model cost:       US$${cost.toFixed(2)}`);

  const failures = rows.filter(r => !r.score.passed);
  if (failures.length) {
    console.log('\nFailures:');
    for (const r of failures) console.log(`\n── ${r.id}${trials > 1 ? ` #${r.trial}` : ''} ──\n${r.score.why.map(w => `  - ${w}`).join('\n')}`);
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  // File name uses the real time, not the frozen clock
  const d = new Date();
  const realStamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const md = [
    `# Voice agent eval results (${realStamp})${PREVIEW ? ' — preview prompt' : ''}`, '',
    `Model ${MODEL}, ${rows.length} runs. Scenarios passed ${scenariosPassed}/${rows.length}; checks passed ${checksPassed}/${checksTotal}; cost US$${cost.toFixed(2)}.`, '',
    mdTable, '',
    '## Transcripts', '',
    ...rows.map(r => [
      `### ${r.score.passed ? 'PASS' : 'FAIL'}: ${r.id}${trials > 1 ? ` #${r.trial}` : ''} (${r.covers})`,
      r.note ? `_${r.note}_` : '',
      r.score.why.length ? r.score.why.map(w => `- ${w}`).join('\n') : '',
      '```', transcript(r.run), '```', '',
    ].filter(Boolean).join('\n')),
  ].join('\n');
  const base = path.join(RESULTS_DIR, realStamp + (PREVIEW ? '-preview' : ''));
  fs.writeFileSync(`${base}.md`, md);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ model: MODEL, preview: PREVIEW, now: SPEC.now, scenariosPassed, runs: rows.length, checksPassed, checksTotal, cost, rows: rows.map(r => ({ id: r.id, trial: r.trial, checks: r.score.checks, passed: r.score.passed, why: r.score.why, retries: r.score.retries, saved: r.run.saved, log: r.run.log, usage: r.run.usage })) }, null, 2));
  fs.copyFileSync(`${base}.md`, path.join(RESULTS_DIR, 'latest.md'));
  fs.copyFileSync(`${base}.json`, path.join(RESULTS_DIR, 'latest.json'));
  console.log(`\nTranscripts: ${path.relative(ROOT, base)}.md (also results/latest.md)`);
  process.exit(failures.length ? 1 : 0);
}

if (require.main === module) main().catch(err => { console.error(err); process.exit(2); });

module.exports = { score, amounts, wordsToNumber, wrongWeekdays };
