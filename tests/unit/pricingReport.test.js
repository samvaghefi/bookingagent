'use strict';

// Pricing comparison report: the numbers it computes itself, its schemas, and its HTML.

const { monthlyProfit, breakEvenCallsPerDay, buildHtml, toCad, RESEARCH_SCHEMA, ANALYSIS_SCHEMA, DEFAULTS, FEATURES } = require('../../competitor-monitor/pricingReport');

describe('profit maths (same basis as the admin pricing calculator)', () => {
  test('break-even matches the console: Solo ~2.0, Starter ~5.2, Pro ~10.5 calls a day', () => {
    expect(breakEvenCallsPerDay(39)).toBeCloseTo(2.0, 1);
    expect(breakEvenCallsPerDay(99)).toBeCloseTo(5.2, 1);
    expect(breakEvenCallsPerDay(199)).toBeCloseTo(10.5, 1);
  });

  test('fixed price: profit falls with calls and goes negative past break-even', () => {
    const solo = { monthlyPrice: 39 };
    expect(monthlyProfit(solo, 1)).toBeGreaterThan(0);
    expect(monthlyProfit(solo, 3)).toBeLessThan(0);
    // 1 call/day: 39 − (30×2.5×0.221 + 30×0.6×2×0.045 + 1.59 + 39×0.029 + 0.30)
    expect(monthlyProfit(solo, 1)).toBeCloseTo(39 - (16.575 + 1.62 + 1.59 + 1.131 + 0.3), 2);
  });

  test('included minutes + overage: usage above the allowance is billed, so heavy shops stay profitable', () => {
    const plan = { monthlyPrice: 39, includedMinutes: 150, overagePerMinute: 0.35 };
    expect(monthlyProfit(plan, 2)).toBeCloseTo(monthlyProfit({ monthlyPrice: 39 }, 2), 2); // 150 min used: nothing extra
    expect(monthlyProfit(plan, 10)).toBeGreaterThan(0);
    expect(monthlyProfit({ monthlyPrice: 39 }, 10)).toBeLessThan(0);
  });

  test('uses the unit costs it is given', () => {
    const cheap = { ...DEFAULTS, costPerMinute: 0.1 };
    expect(monthlyProfit({ monthlyPrice: 39 }, 5, cheap)).toBeGreaterThan(monthlyProfit({ monthlyPrice: 39 }, 5));
  });
});

test('prices convert to CAD; unknown currencies are not guessed', () => {
  expect(toCad({ price: 50, currency: 'USD' }, { usdToCad: 1.38 })).toBe(69);
  expect(toCad({ price: 45, currency: 'CAD' }, DEFAULTS)).toBe(45);
  expect(toCad({ price: 45, currency: 'other' }, DEFAULTS)).toBeNull();
  expect(toCad({ price: null, currency: 'USD' }, DEFAULTS)).toBeNull();
});

describe('schemas are valid for structured outputs', () => {
  // Every object: additionalProperties false and every property required
  const walk = (s, path = '$') => {
    if (s.type === 'object' || (Array.isArray(s.type) && s.type.includes('object'))) {
      expect([path, s.additionalProperties]).toEqual([path, false]);
      expect([path, [...s.required].sort()]).toEqual([path, Object.keys(s.properties).sort()]);
      Object.entries(s.properties).forEach(([k, v]) => walk(v, `${path}.${k}`));
    }
    if (s.items) walk(s.items, `${path}[]`);
  };
  test('research', () => walk(RESEARCH_SCHEMA));
  test('analysis', () => walk(ANALYSIS_SCHEMA));
});

describe('buildHtml', () => {
  const research = [{
    name: 'Squire <b>', summary: '', pricingModel: 'fixed_monthly',
    tiers: [{ tier: 'Independent', price: 30, currency: 'USD', per: 'month', staffIncluded: '1', keyFeatures: ['Booking'], priceNote: '' },
      { tier: 'Titan', price: null, currency: 'USD', per: 'custom_quote', staffIncluded: 'many', keyFeatures: [], priceNote: 'Ask sales' }],
    usageFees: [{ fee: 'Card', amount: '2.9% + $0.30' }],
    aiReceptionist: { offered: 'add_on', product: 'Operator', price: '$99/mo', notes: '' },
    features: Object.fromEntries(Object.keys(FEATURES).map(k => [k, 'yes'])),
    sources: ['https://getsquire.com/pricing', 'javascript:alert(1)'], confidence: 'high',
  }];
  const analysis = {
    executiveSummary: 'Solo is cheap.',
    bimblyPositioning: [{ plan: 'solo', closestCompetitorTiers: ['Squire Independent'], verdict: 'underpriced', reasoning: 'r' }],
    pricingModels: [{ model: 'Included minutes + overage', howItWorks: 'h', competitorsUsingIt: ['SkipCalls'], prosForBimbly: ['p'], consForBimbly: ['c'], fit: 'best' }],
    recommendation: { model: 'Included minutes + overage', summary: 's', plans: [{ plan: 'solo', monthlyPrice: 49, includedMinutes: 150, overagePerMinute: 0.35, extraStaffPrice: null, whatChanges: 'w' }], why: ['y'], risks: ['k'], howToTest: ['t'] },
    gapsAndOpportunities: ['g'],
  };
  const html = buildHtml({ research, failed: ['Resurva (timeout)'], analysis, unit: DEFAULTS, dateStr: '2026-11-30' });

  test('has every section, Bimbly first in the price table, USD converted', () => {
    for (const h of ['Recommendation: Included minutes + overage', 'Profit per shop per month', 'Where each Bimbly plan sits', 'Pricing models', 'Prices and plans, side by side', 'Features', 'Sources']) expect(html).toContain(h);
    const prices = html.slice(html.indexOf('Prices and plans, side by side'));
    expect(prices.indexOf('<strong>Bimbly</strong>')).toBeGreaterThan(0);
    expect(prices.indexOf('<strong>Bimbly</strong>')).toBeLessThan(prices.indexOf('Squire'));
    expect(html).toContain('≈ C$41.40'); // US$30 × 1.38
    expect(html).toContain('Ask sales');
    expect(html).toContain('Not researched (errors): Resurva (timeout)');
    expect(html).toContain('C$49'); // recommended Solo price
    expect(html).toContain('C$0.045 per text'); // unit costs keep 3 decimals
  });
  test('escapes researched text and drops non-web links', () => {
    expect(html).not.toContain('Squire <b>');
    expect(html).toContain('Squire &lt;b&gt;');
    expect(html).not.toContain('href="javascript');
  });
});
