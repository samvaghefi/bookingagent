'use strict';

// Daily intel: which pages are watched and when a page counts as changed.

const { pagesOf, lineDiff, isMeaningful, classifyPage } = require('../../competitor-monitor/pages');
const competitors = require('../../competitor-monitor/competitors');

const NOW = new Date('2026-11-30T12:00:00Z');
const v = (id, hash, text, daysAgo = 1) => ({ id, content_hash: hash, content_text: text, updated_at: new Date(NOW - daysAgo * 86400000).toISOString() });

describe('pagesOf', () => {
  test('home and pricing keep their old snapshot keys; extra pages are keyed by URL', () => {
    const pages = pagesOf({ url: 'https://a.com', pricingUrl: 'https://a.com/pricing', pages: [{ label: 'AI', url: 'https://a.com/ai' }, { label: 'Fees', url: 'https://a.com/fees', kind: 'pricing' }] });
    expect(pages.map(p => [p.key, p.kind])).toEqual([['main', 'content'], ['pricing', 'pricing'], ['page:https://a.com/ai', 'content'], ['page:https://a.com/fees', 'pricing']]);
  });
  test('a home or pricing page whose URL changed starts fresh, keyed by its new URL', () => {
    expect(pagesOf({ url: 'https://biz.x.com', pricingUrl: 'https://biz.x.com/p', rebaselined: ['pricing'] }).map(p => p.key))
      .toEqual(['main', 'page:https://biz.x.com/p']);
    const booksy = competitors.find(c => c.name === 'Booksy');
    expect(pagesOf(booksy).slice(0, 2).map(p => p.key)).toEqual(['page:https://biz.booksy.com', 'page:https://biz.booksy.com/pricing']);
    const square = competitors.find(c => c.name === 'Square Appointments');
    expect(pagesOf(square).slice(0, 2).map(p => p.key)).toEqual(['main', 'page:https://squareup.com/ca/en/appointments/pricing']);
  });
  test('no pricing page, or one equal to the home page, is skipped; blocked sites have no pages', () => {
    expect(pagesOf({ url: 'https://a.com' }).map(p => p.key)).toEqual(['main']);
    expect(pagesOf({ url: 'https://a.com', pricingUrl: 'https://a.com' }).map(p => p.key)).toEqual(['main']);
    expect(pagesOf({ url: 'https://a.com', fetchPages: false })).toEqual([]);
  });
});

describe('the competitor list', () => {
  const allUrls = competitors.flatMap(c => [c.url, c.pricingUrl, ...(c.pages || []).map(p => p.url)]).filter(Boolean);
  test('covers every page the user listed (2026-11-29)', () => {
    for (const u of [
      'https://getsquire.com/pricing', 'https://getsquire.com/features/operator',
      'https://biz.booksy.com/pricing', 'https://biz.booksy.com/pricing-plans', 'https://biz.booksy.com/en-us/features/ai-receptionist-beta',
      'https://squareup.com/ca/en/appointments/pricing', 'https://squareup.com/ca/en/app-marketplace/app/ai-receptionist',
      'https://skipcalls.com/integrations/square', 'https://www.setmore.com/pricing',
      'https://resurva.com/pricing/', 'https://resurva.com/all-text-everything/',
      'https://www.dashbooking.com/business', 'https://landing.dashbooking.com/fr',
    ]) expect(allUrls).toContain(u);
  });
  test('keeps the earlier competitors', () => {
    const names = competitors.map(c => c.name);
    for (const n of ['Fresha', 'Vagaro', 'Aura Salonware', 'Barberly', 'Boulevard', 'Mangomint', 'Mindbody']) expect(names).toContain(n);
  });
  test('every entry is well formed and unique', () => {
    const names = competitors.map(c => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of competitors) {
      expect(c.url).toMatch(/^https:\/\//);
      expect(c.newsQuery).toBeTruthy();
      for (const p of c.pages || []) { expect(p.label).toBeTruthy(); expect(p.url).toMatch(/^https:\/\//); }
    }
    const keys = competitors.flatMap(c => pagesOf(c).map(p => `${c.name}|${p.key}`));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('lineDiff / isMeaningful', () => {
  test('lines added and removed, whitespace ignored', () => {
    expect(lineDiff('A\nB  b\nC', 'A\nB b\nD\nE')).toEqual({ added: ['D', 'E'], removed: ['C'] });
  });
  test('tiny edits are noise; price lines and real copy changes are not', () => {
    expect(isMeaningful(lineDiff('Home', 'Home\nCookie policy'))).toBe(false);
    expect(isMeaningful(lineDiff('Cities: Port Elizabeth', 'Cities:'))).toBe(false);
    expect(isMeaningful(lineDiff('Pro', 'Pro $29/mo'))).toBe(true);
    expect(isMeaningful(lineDiff('Plan', 'Plan\n2.6% + 15¢ per transaction'))).toBe(true);
    expect(isMeaningful(lineDiff('', 'Meet Operator, your AI front desk that answers every call'))).toBe(true);
    expect(isMeaningful({ added: [], removed: [] })).toBe(false);
  });
});

describe('classifyPage', () => {
  test('first time: baseline, no alert', () => {
    expect(classifyPage([], 'h1', 'text', NOW)).toEqual({ action: 'baseline' });
  });
  test('same as the latest version', () => {
    expect(classifyPage([v('a', 'h1', 'x')], 'h1', 'x', NOW)).toEqual({ action: 'same', id: 'a' });
  });
  test('a page flipping back to a version seen recently (A/B test) is not a change', () => {
    expect(classifyPage([v('b', 'h2', 'B'), v('a', 'h1', 'A', 5)], 'h1', 'A', NOW)).toEqual({ action: 'seen-before', id: 'a' });
  });
  test('a version last seen over 90 days ago counts as new again', () => {
    const r = classifyPage([v('b', 'h2', 'Basic $20/mo'), v('a', 'h1', 'Basic $10/mo', 120)], 'h1', 'Basic $10/mo', NOW);
    expect(r).toMatchObject({ action: 'new', meaningful: true, diff: { added: ['Basic $10/mo'], removed: ['Basic $20/mo'] } });
  });
  test('a new version is diffed against the latest one', () => {
    const r = classifyPage([v('a', 'h1', 'Starter\n$29/mo')], 'h2', 'Starter\n$35/mo', NOW);
    expect(r).toEqual({ action: 'new', meaningful: true, diff: { added: ['$35/mo'], removed: ['$29/mo'] } });
    expect(classifyPage([v('a', 'h1', 'Home')], 'h2', 'Home\nCookie policy', NOW)).toMatchObject({ action: 'new', meaningful: false });
  });
});

describe('checkPages (fetch + store, with fakes)', () => {
  const { checkPages, sha256 } = require('../../competitor-monitor/pageCheck');
  const competitor = { name: 'Acme', url: 'https://acme.test', pricingUrl: 'https://acme.test/pricing', pages: [{ label: 'AI Receptionist', url: 'https://acme.test/ai' }] };
  const longText = s => `${s}\n${'Acme helps salons run their whole business from one simple app.'}`;
  function makeStore(rows = {}) {
    const calls = { touch: [], insert: [] };
    return {
      calls,
      versions: async (name, key) => rows[key] || [],
      touch: async id => calls.touch.push(id),
      insert: async (name, key, hash) => calls.insert.push([key, hash]),
    };
  }

  test('first run of a page stores it without alerting; unchanged pages are touched', async () => {
    const home = longText('Welcome');
    const store = makeStore({ main: [v('m1', sha256(home), home)] });
    const fetchText = async url => (url.endsWith('/pricing') ? longText('Pro $29/mo') : url.endsWith('/ai') ? longText('AI answers calls') : home);
    const r = await checkPages(competitor, { store, fetchText });
    expect(r).toEqual({ pageChanges: [], errors: [] });
    expect(store.calls.touch).toEqual(['m1']);
    expect(store.calls.insert.map(i => i[0])).toEqual(['pricing', 'page:https://acme.test/ai']);
  });

  test('a real pricing change is reported with what was added and removed', async () => {
    const before = longText('Pro $29/mo');
    const store = makeStore({ pricing: [v('p1', sha256(before), before)] });
    const fetchText = async url => (url.endsWith('/pricing') ? longText('Pro $35/mo') : longText('Same'));
    const r = await checkPages({ ...competitor, pages: [] }, { store, fetchText });
    expect(r.pageChanges).toEqual([{ label: 'Pricing page', url: 'https://acme.test/pricing', kind: 'pricing', added: ['Pro $35/mo'], removed: ['Pro $29/mo'] }]);
  });

  test('a fetch error or an empty page is reported per page and the rest still run', async () => {
    const store = makeStore();
    const fetchText = async url => { if (url.endsWith('/ai')) throw new Error('Request failed with status code 403'); return url.endsWith('/pricing') ? '' : longText('Hi'); };
    const r = await checkPages(competitor, { store, fetchText });
    expect(r.errors).toEqual([
      'Pricing page (https://acme.test/pricing) check failed: page had almost no readable text',
      'AI Receptionist (https://acme.test/ai) check failed: Request failed with status code 403',
    ]);
    expect(store.calls.insert.map(i => i[0])).toEqual(['main']);
  });

  test('nothing is reported on the very first run of the monitor', async () => {
    const before = longText('Pro $29/mo');
    const store = makeStore({ pricing: [v('p1', sha256(before), before)] });
    const r = await checkPages({ ...competitor, pages: [] }, { store, isFirstRun: true, fetchText: async () => longText('Pro $99/mo') });
    expect(r.pageChanges).toEqual([]);
  });
});
