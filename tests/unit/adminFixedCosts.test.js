'use strict';

// Admin console fixed costs: spreading over a period, validation, effect on profit.

const { fixedCostsFor, buildReport } = require('../../server/adminStats');
const { validateFixedCost } = require('../../server/adminFixedCosts');
const { DateTime } = require('luxon');

const NOW = new Date('2026-12-15T17:00:00Z');
const NOV = { from: '2026-11-01T00:00:00.000-04:00', to: '2026-11-30T23:59:59.999-05:00' };
const cost = over => ({ id: 'f1', name: 'Render', amount: 25, currency: 'CAD', started_on: '2026-01-01', ended_on: null, ...over });

describe('fixedCostsFor', () => {
  test('a whole month counts about one month', () => {
    const r = fixedCostsFor([cost()], NOV.from, NOV.to, { now: NOW });
    expect(r.total).toBeCloseTo(25 * 30 / 30.44, 1); // 30 days of November
    expect(r.monthly).toBe(25);
  });

  test('USD is converted', () => {
    const r = fixedCostsFor([cost({ amount: 10, currency: 'USD' })], NOV.from, NOV.to, { usdToCad: 1.4, now: NOW });
    expect(r.items[0].monthlyCad).toBe(14);
    expect(r.monthly).toBe(14);
  });

  test('only the days it was paid for: started mid-month, stopped mid-month', () => {
    const started = fixedCostsFor([cost({ started_on: '2026-11-16' })], NOV.from, NOV.to, { now: NOW });
    expect(started.total).toBeCloseTo(25 * 15 / 30.44, 1);
    const stopped = fixedCostsFor([cost({ ended_on: '2026-11-10' })], NOV.from, NOV.to, { now: NOW });
    expect(stopped.total).toBeCloseTo(25 * 10 / 30.44, 1);
    expect(stopped.monthly).toBe(0); // not running today
  });

  test('a cost outside the period counts nothing; a future one is not running yet', () => {
    expect(fixedCostsFor([cost({ started_on: '2026-12-01' })], NOV.from, NOV.to, { now: NOW }).total).toBe(0);
    expect(fixedCostsFor([cost({ ended_on: '2026-10-31' })], NOV.from, NOV.to, { now: NOW }).total).toBe(0);
    expect(fixedCostsFor([cost({ started_on: '2027-01-01' })], NOV.from, NOV.to, { now: NOW }).monthly).toBe(0);
  });

  test('no costs → zeros', () => {
    expect(fixedCostsFor([], NOV.from, NOV.to)).toEqual({ items: [], total: 0, monthly: 0 });
  });
});

test('buildReport: costs and profit include fixed costs, shop numbers stay separate', () => {
  const r = buildReport({
    businesses: [{ id: 'b1', name: 'Shop', email: 'o@s.ca', plan: 'solo', subscription_status: 'active', is_active: true, twilio_phone: null, stripe_subscription_id: 'sub', created_at: '2026-10-01T00:00:00Z' }],
    calls: [], bookings: [], paid: { b1: { grossCad: 100, invoices: 1 } },
    fixedCosts: [cost({ amount: 30.44 })],
    period: { key: 'last_month', label: 'Last month', ...NOV }, now: NOW,
  });
  const t = r.totals;
  expect(t.fixedCosts).toBeCloseTo(30, 1);
  expect(t.fixedMonthly).toBe(30.44);
  expect(t.shopCosts).toBeCloseTo(3.2, 1); // Stripe fee on C$100
  expect(t.costs).toBeCloseTo(t.shopCosts + t.fixedCosts, 2);
  expect(t.profitBeforeFixed).toBeCloseTo(100 - t.shopCosts, 2);
  expect(t.profit).toBeCloseTo(100 - t.shopCosts - t.fixedCosts, 2);
  expect(r.fixedCosts[0]).toMatchObject({ name: 'Render', running: true });
});

describe('validateFixedCost', () => {
  const now = DateTime.fromISO('2026-11-29T12:00:00', { zone: 'America/Toronto' });
  test('cleans up a good entry; start defaults to the first of this month', () => {
    expect(validateFixedCost({ name: '  Render   web ', amount: '$1,025.499', currency: 'USD' }, now))
      .toEqual({ value: { name: 'Render web', amount: 1025.5, currency: 'USD', started_on: '2026-11-01', ended_on: null, note: null } });
    expect(validateFixedCost({ name: 'Domain', amount: 0, startedOn: '2026-03-01', endedOn: '2026-11-30', note: ' yearly / 12 ' }, now).value)
      .toMatchObject({ amount: 0, currency: 'CAD', started_on: '2026-03-01', ended_on: '2026-11-30', note: 'yearly / 12' });
  });
  test('says which field is wrong', () => {
    const field = b => validateFixedCost({ name: 'X', amount: 5, ...b }, now).field;
    expect(field({ name: '  ' })).toBe('name');
    expect(field({ name: 'x'.repeat(81) })).toBe('name');
    expect(field({ amount: '' })).toBe('amount');
    expect(field({ amount: 'abc' })).toBe('amount');
    expect(field({ amount: -1 })).toBe('amount');
    expect(field({ amount: 100001 })).toBe('amount');
    expect(field({ currency: 'EUR' })).toBe('currency');
    expect(field({ startedOn: '2026-13-01' })).toBe('startedOn');
    expect(field({ startedOn: '2026-11-10', endedOn: '2026-11-01' })).toBe('endedOn');
    expect(field({ endedOn: 'soon' })).toBe('endedOn');
  });
});
