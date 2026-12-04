'use strict';

// Voice AI preview switch, and the fixes from the first preview (now on every shop).

jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));

const fs = require('fs');
const path = require('path');
const { isAiPreview, clearCallerPhoneAlias, PREVIEW_EMAILS } = require('../../server/aiPreview');
const { buildSystemPrompt } = require('../../server/vapiService');

const shop = email => ({ name: 'Test Shop', email, timezone: 'America/Toronto', business_hours: null, team_members: [] });

test('only the listed shops are in preview', () => {
  for (const email of PREVIEW_EMAILS) {
    expect(email).toBe(email.trim().toLowerCase());
    expect(isAiPreview(shop(email.toUpperCase()))).toBe(true);
  }
  expect(isAiPreview(shop('owner@realshop.ca'))).toBe(false);
  expect(isAiPreview(shop(null))).toBe(false);
  expect(isAiPreview(null)).toBe(false);
});

test('preview prompt: same as the main prompt when no preview runs, otherwise used for preview shops only', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
  const main = read('vapi-system-prompt.txt');
  const preview = read('vapi-system-prompt.preview.txt');
  if (!PREVIEW_EMAILS.length) { expect(preview).toBe(main); return; }
  expect(preview).not.toBe(main);
  const previewShop = buildSystemPrompt(shop(PREVIEW_EMAILS[0]));
  const otherShop = buildSystemPrompt(shop('owner@realshop.ca'));
  expect(previewShop).not.toBe(otherShop);
  expect(otherShop).toBe(buildSystemPrompt(shop('another@realshop.ca')));
});

test('current preview (Framar Salon): returning callers, in the preview prompt and tools only', () => {
  expect(PREVIEW_EMAILS).toEqual(['demo@bimblyai.com']);
  const { callToolDefs } = require('../../server/vapiService');
  const names = b => callToolDefs(b).map(d => d.function.name);
  expect(names(shop('demo@bimblyai.com'))).toContain('identifyCaller');
  expect(names(shop('owner@realshop.ca'))).not.toContain('identifyCaller');
  expect(names(null)).not.toContain('identifyCaller');
  const framar = buildSystemPrompt(shop('demo@bimblyai.com'));
  const other = buildSystemPrompt(shop('owner@realshop.ca'));
  for (const line of ['call identifyCaller (once per call)', 'Never ask whether this is their first visit', 'use exactly the letters they said']) {
    expect(framar).toContain(line);
    expect(other).not.toContain(line);
  }
});

test('every shop gets the 2026-12-03 Framar call fixes (rolled out 2026-12-04)', () => {
  const prompt = buildSystemPrompt(shop('owner@realshop.ca'));
  for (const line of [
    "Don't say a date out loud",
    'ask about it once, with this question only',
    'send customerName as "Phone caller (name not given)"',
    'After you call endCall, say nothing more',
  ]) expect(prompt).toContain(line);
});

test('every shop gets the rolled-out prompt (caller number, prices when asked, date list)', () => {
  const prompt = buildSystemPrompt(shop('owner@realshop.ca'));
  expect(prompt).toContain('send customerPhone as "caller"');
  expect(prompt).toContain('Only say a price when the caller asks about price');
  expect(prompt).toContain('lists the coming dates with their weekdays');
  expect(prompt).not.toContain("Is it the same number you're calling from?");
});

test('a phone with no digits ("caller") is cleared so caller ID fills it in', () => {
  expect(clearCallerPhoneAlias({ customerPhone: 'caller' }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias({ customerPhone: 'same number' }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias({ customerPhone: '416 555 0142' }).customerPhone).toBe('416 555 0142');
  expect(clearCallerPhoneAlias({ customerPhone: null }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias(null)).toBeNull();
});

describe('checkAvailability date list (every shop)', () => {
  const TZ = 'America/Toronto';
  afterEach(() => jest.restoreAllMocks());

  // Fresh modules, with the clock frozen at Wednesday Jan 13 2027, 10 AM on the luxon they use
  function load() {
    jest.resetModules();
    jest.doMock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
    const { DateTime, Settings } = require('luxon');
    const frozen = DateTime.fromISO('2027-01-13T10:00', { zone: TZ }).toMillis();
    Settings.now = () => frozen;
    const svc = require('../../server/availabilityService');
    jest.spyOn(svc, 'loadContext').mockImplementation(async business => ({
      business, tz: TZ, members: svc.normalizeMembers(business),
      services: [{ name: "Men's Haircut", duration_minutes: 30 }], bookings: [], blockRows: [], google: [],
    }));
    return require('../../server/callTools');
  }
  const biz = email => ({ id: 'b', email, timezone: TZ, team_members: [{ name: 'Sam' }],
    business_hours: { friday: { open: '09:00', close: '18:00', closed: false } } });

  test('replies list the next 14 dates with the right weekdays', async () => {
    const { handleCheckAvailability } = load();
    for (const email of ['demo@bimblyai.com', 'owner@realshop.ca']) {
      const reply = await handleCheckAvailability(biz(email), { date: '2027-01-15', time: '10:00' });
      expect(reply).toMatch(/^Today is Wednesday, January 13, 2027 and it is 10:00 AM\. Coming dates: Thursday, January 14 is 2027-01-14; Friday, January 15 is 2027-01-15;/);
      expect(reply).toContain('Wednesday, January 20 is 2027-01-20');
      expect(reply).toContain('Wednesday, January 27 is 2027-01-27. Yes, 10 AM on Friday, January 15 is available');
      expect(reply).not.toContain('2027-01-28');
    }
  });
});
