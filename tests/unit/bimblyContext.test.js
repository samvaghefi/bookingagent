'use strict';

// The competitor monitor describes Bimbly from the code. If a feature's marker
// stops matching (code renamed/moved), this fails so the marker gets updated
// instead of the feature silently vanishing from the intel reports.
const ctx = require('../../competitor-monitor/bimbly-context');
const plans = require('../../dashboard/plans');

test('every shipped-feature marker matches the code', () => {
  const fs = require('fs');
  const path = require('path');
  for (const s of ctx.SHIPPED) {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', s.file), 'utf8');
    if (s.pattern) expect({ feature: s.feature, found: s.pattern.test(src) }).toEqual({ feature: s.feature, found: true });
  }
  expect(ctx.keyFeatures).toHaveLength(ctx.SHIPPED.length);
});

test('plans and prices come from dashboard/plans.js', () => {
  expect(ctx.pricing.map(p => [p.plan, p.price])).toEqual(plans.PLAN_ORDER.map(id => [plans.PLAN_INFO[id].name, plans.PLAN_INFO[id].price]));
  expect(ctx.everyPlanIncludes).toEqual(plans.EVERY_PLAN);
});

test('multi-staff is described as shipped, never as missing', () => {
  expect(ctx.multiStaff).toMatch(/^Yes\. Solo: 1 team member; Starter: up to 4 team members; Pro: unlimited team members/);
  // Backlog items that only mention these words in passing (a second processor for
  // deposits, several shops) are real gaps, not claims that the shipped feature is missing
  const others = /^(Square as a second payment processor|Multi-shop \/ franchise plan)/;
  expect(ctx.missingFeatures.filter(f => !others.test(f)).join(' ')).not.toMatch(/multi|barber|team member support|walk-in|booking page|deposit|client profile/i);
});

test('dashboard team limits come from the same file', () => {
  expect([plans.teamLimit('solo'), plans.teamLimit('starter'), plans.teamLimit('pro'), plans.teamLimit('nope')]).toEqual([1, 4, Infinity, 1]);
});
