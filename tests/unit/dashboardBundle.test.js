'use strict';

// The dashboard is compiled at server start; a syntax error there would stop
// the deploy. Build it here so CI catches it first.

const { build, sourceFiles, usedReactApis } = require('../../server/dashboardBundle');

test('dashboard/src builds into one bundle with React included', () => {
  const b = build();
  expect(b.name).toMatch(/^app\.[0-9a-f]{12}\.js$/);
  expect(b.js.length).toBeGreaterThan(100_000);
  expect(b.js).not.toMatch(/\bimport\s+React\b/); // bundled, no imports left
  expect(b.html).toContain(`<script src="/dashboard/${b.name}"></script>`);
  expect(b.html).not.toMatch(/unpkg\.com|babel/i);
});

test('source files are numbered so their order is explicit', () => {
  const files = sourceFiles();
  expect(files[0]).toBe('01-core.jsx');
  expect(files[files.length - 1]).toMatch(/-app\.jsx$/);
});

test('every React/ReactDOM function the dashboard calls exists in the bundled build', () => {
  // ReactDOM in the bundle = react-dom + createRoot from react-dom/client (see dashboardBundle.js)
  const React = require('react');
  const ReactDOM = { ...require('react-dom'), createRoot: require('react-dom/client').createRoot };
  const used = usedReactApis();
  expect(used.ReactDOM).toEqual(expect.arrayContaining(['createRoot', 'createPortal']));
  for (const name of used.React) expect(typeof React[name]).not.toBe('undefined');
  for (const name of used.ReactDOM) expect(typeof ReactDOM[name]).toBe('function');
});
