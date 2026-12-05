'use strict';

// Walk-in "your place in line" page: short names only, own row highlighted, view only.

jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
const { shortName, queueView, page, joinedMessage } = require('../../server/queueStatusPage');

const line = [
  { id: 'a', customer_name: 'Alex Morgan', customer_phone: '+14165550101', service: 'Fade', status: 'notified' },
  { id: 'b', customer_name: 'jordan', customer_phone: '+14165550102', service: 'Beard', status: 'waiting' },
  { id: 'c', customer_name: 'Mary Jane Smith', customer_phone: '+14165550103', service: 'Cut', status: 'waiting' },
];

test('names: first name + last initial, nothing else', () => {
  expect(shortName('Alex Morgan')).toBe('Alex M.');
  expect(shortName('jordan')).toBe('Jordan');
  expect(shortName('Mary Jane Smith')).toBe('Mary S.');
  expect(shortName('  ')).toBe('Guest');
});

test('waiting: position, people ahead, the whole line with "You" for their own row', () => {
  const v = queueView(line, line[2]);
  expect(v).toMatchObject({ state: 'waiting', position: 3, ahead: 2, total: 3 });
  expect(v.rows).toEqual([
    { position: 1, name: 'Alex M.', you: false, up: true },
    { position: 2, name: 'Jordan', you: false, up: false },
    { position: 3, name: 'You', you: true, up: false },
  ]);
});

test('never phone numbers or services in what the page gets', () => {
  const json = JSON.stringify(queueView(line, line[1]));
  expect(json).not.toMatch(/555|Fade|Beard|Morgan|Smith/);
});

test('their turn, served, and gone (no-show / removed / expired): no line shown after they leave', () => {
  expect(queueView(line, line[0]).state).toBe('up');
  expect(queueView(line.slice(1), { id: 'a', status: 'served' })).toMatchObject({ state: 'served', rows: [] });
  expect(queueView(line.slice(1), { id: 'a', status: 'no_show' })).toMatchObject({ state: 'gone', rows: [] });
  expect(queueView(line.slice(1), { id: 'a', status: 'removed' }).state).toBe('gone');
  expect(queueView([], { id: 'z', status: 'waiting' }).state).toBe('gone'); // older than 24h
});

test('page is branded for the shop, escaped, and has no actions', () => {
  const html = page({ name: 'Fade <Room>', address: '1 King St', logo_url: 'https://x/logo.png' }, 'tok_abcdefghijklmnopqrstu');
  expect(html).toContain('Fade &lt;Room&gt;');
  expect(html).toContain('1 King St');
  expect(html).toContain('https://x/logo.png');
  expect(html).toContain('Powered by');
  expect(html).not.toMatch(/<button|<form/i);
});

test('"you\'re in line" text: first name, position, link', () => {
  expect(joinedMessage({ customerName: 'alex morgan', businessName: 'Fade Room', position: 3, url: 'https://book.bimblyai.com/line/abc' }))
    .toBe("Hi Alex, you're #3 in line at Fade Room. See your place live: https://book.bimblyai.com/line/abc We'll text you when it's your turn.");
});
