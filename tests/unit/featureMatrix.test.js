'use strict';

// The admin console's Features tab (server/featureMatrix.js) must match the code:
// every dashboard route is listed, team-member access matches staffAccess.js, and
// plan limits point at the code that enforces them.
const fs = require('fs');
const path = require('path');
const { FEATURES, CHANGES, PLAN_ORDER, plansOf } = require('../../server/featureMatrix');
const { STAFF_ROUTES, isStaffAllowed } = require('../../server/staffAccess');
const { featuresTab } = require('../../server/adminFeatures');

const ROOT = path.join(__dirname, '../..');
const ROUTE_FILES = ['server/dashboardRoutes.js', 'server/calendarRoutes.js', 'server/exportRoutes.js', 'server/logoRoutes.js'];
const VALUES = ['yes', 'no', 'part', 'auto', 'na'];

function appRoutes() {
  const out = [];
  for (const f of ROUTE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|delete)\(\s*'(\/api\/[^']+)'/g)) out.push(`${m[1].toUpperCase()} ${m[2]}`);
  }
  return out;
}
const listed = FEATURES.flatMap(f => f.routes || []);
const staffOk = r => { const [m, p] = r.split(' '); return isStaffAllowed(m, p); };

test('found the dashboard routes', () => {
  expect(appRoutes().length).toBeGreaterThan(40);
});

test.each(appRoutes())('every dashboard route is in the feature list: %s', r => {
  expect(listed).toContain(r);
});

test.each(listed)('listed route exists in the code: %s', r => {
  expect(appRoutes()).toContain(r);
});

test.each(FEATURES.map(f => [f.feature, f]))('valid values: %s', (_, f) => {
  expect(VALUES).toContain(f.owner);
  expect(VALUES).toContain(f.team);
  expect(f.area && f.feature).toBeTruthy();
  for (const p of plansOf(f)) expect(PLAN_ORDER).toContain(p);
});

test.each(FEATURES.filter(f => f.routes).map(f => [f.feature, f]))('team column matches staffAccess.js: %s', (_, f) => {
  const allowed = f.routes.filter(staffOk).length;
  if (f.team === 'yes') expect(allowed).toBe(f.routes.length);
  if (f.team === 'no' || f.team === 'na') expect(allowed).toBe(0);
  if (f.team === 'part') { expect(allowed).toBeGreaterThan(0); expect(allowed).toBeLessThan(f.routes.length); }
});

test('every route team members may call is shown as something they can do', () => {
  for (const r of STAFF_ROUTES) {
    const row = FEATURES.find(f => (f.team === 'yes' || f.team === 'part') && (f.routes || []).some(x => { const [m, p] = x.split(' '); return m === r.method && r.re.test(p); }));
    expect({ route: `${r.method} ${r.re}`, listed: !!row }).toEqual({ route: `${r.method} ${r.re}`, listed: true });
  }
});

test.each(FEATURES.filter(f => f.plans && f.plans.length < PLAN_ORDER.length).map(f => [f.feature, f]))('plan limit points at real code: %s', (_, f) => {
  expect(f.gate).toBeTruthy();
  const src = fs.readFileSync(path.join(ROOT, f.gate.file), 'utf8');
  expect(f.gate.pattern.test(src)).toBe(true);
});

test('changes are newest first with a valid kind', () => {
  const dates = CHANGES.map(c => c.date);
  expect([...dates].sort().reverse()).toEqual(dates);
  for (const c of CHANGES) expect(['new', 'fix', 'change']).toContain(c.kind);
});

test('tab renders every feature and escapes text', () => {
  const html = featuresTab();
  expect((html.match(/data-q="/g) || []).length).toBe(FEATURES.length);
  expect(html).not.toMatch(/"Powered by Bimbly" shown/); // quotes are escaped
});
