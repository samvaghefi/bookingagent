'use strict';

// Voice AI preview: only the listed shops get the preview prompt and webhook rules.

jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));

const fs = require('fs');
const path = require('path');
const { isAiPreview, clearCallerPhoneAlias, PREVIEW_EMAILS } = require('../../server/aiPreview');
const { buildSystemPrompt } = require('../../server/vapiService');

const shop = email => ({ name: 'Test Shop', email, timezone: 'America/Toronto', business_hours: null, team_members: [] });

test('only Framar Salon (demo@bimblyai.com) is a preview shop', () => {
  expect(PREVIEW_EMAILS).toEqual(['demo@bimblyai.com']);
  expect(isAiPreview(shop('demo@bimblyai.com'))).toBe(true);
  expect(isAiPreview(shop(' Demo@BimblyAI.com '))).toBe(true);
  expect(isAiPreview(shop('owner@realshop.ca'))).toBe(false);
  expect(isAiPreview(shop('faderoom@bimblyai.com'))).toBe(false);
  expect(isAiPreview(shop(null))).toBe(false);
  expect(isAiPreview(null)).toBe(false);
});

test('preview shops get the preview prompt, every other shop the normal one', () => {
  const preview = buildSystemPrompt(shop('demo@bimblyai.com'));
  const normal = buildSystemPrompt(shop('owner@realshop.ca'));
  expect(preview).toContain('send customerPhone as "caller"');
  expect(preview).toContain('Only say a price when the caller asks about price');
  expect(normal).not.toContain('"caller"');
  expect(normal).not.toContain('Only say a price when the caller asks');
  expect(normal).toContain('Is it the same number you\'re calling from?');
});

test('the preview prompt differs from the normal one only in the preview changes', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').split('\n');
  const normal = read('vapi-system-prompt.txt');
  const preview = read('vapi-system-prompt.preview.txt');
  const added = preview.filter(l => !normal.includes(l));
  const removed = normal.filter(l => !preview.includes(l));
  expect(added).toHaveLength(6);
  expect(removed).toHaveLength(4);
});

test('a phone with no digits ("caller") is cleared so caller ID fills it in', () => {
  expect(clearCallerPhoneAlias({ customerPhone: 'caller' }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias({ customerPhone: 'same number' }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias({ customerPhone: '416 555 0142' }).customerPhone).toBe('416 555 0142');
  expect(clearCallerPhoneAlias({ customerPhone: null }).customerPhone).toBeNull();
  expect(clearCallerPhoneAlias(null)).toBeNull();
});

describe('checkAvailability date list (preview shops only)', () => {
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

  test('preview shop replies list the next 14 dates with the right weekdays', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(biz('demo@bimblyai.com'), { date: '2027-01-15', time: '10:00' });
    expect(reply).toContain('Coming dates: Thursday, January 14 is 2027-01-14; Friday, January 15 is 2027-01-15;');
    expect(reply).toContain('Wednesday, January 20 is 2027-01-20');
    expect(reply).toContain('Wednesday, January 27 is 2027-01-27.');
    expect(reply).not.toContain('2027-01-28');
  });

  test('other shops get the same reply as before (no date list)', async () => {
    const { handleCheckAvailability } = load();
    const reply = await handleCheckAvailability(biz('owner@realshop.ca'), { date: '2027-01-15', time: '10:00' });
    expect(reply).not.toContain('Coming dates');
    expect(reply).toMatch(/^Today is Wednesday, January 13, 2027 and it is 10:00 AM\. Yes, 10 AM on Friday, January 15 is available/);
  });
});
