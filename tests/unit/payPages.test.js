'use strict';
const pages = require('../../server/payPages');

const SHOP = { province: 'ON', name: 'Fade Room', timezone: 'America/Toronto', address: '88 Dundas St W, Toronto, ON', phone: '+14165550100', booking_slug: 'fade-room' };
const BOOKING = { id: 'bk1', service_ids: ['Skin Fade'], appointment_date: '2026-12-10', appointment_time: '10:30:00', duration_minutes: 45, preferred_barber: 'Marcus', payment_status: 'paid', payment_amount: 4520, tax_amount: 520 };

test('paid: friendly confirmation with details, amounts and calendar links', () => {
  const html = pages.confirmationPage(SHOP, BOOKING, { icsHref: '/pay/ics?t=x' });
  expect(html).toContain("You're booked");
  expect(html).toContain('Thursday, December 10 at 10:30 AM');
  expect(html).toContain('Skin Fade');
  expect(html).toContain('Marcus');
  expect(html).toContain('$40.00');
  expect(html).toContain('$5.20');
  expect(html).toContain('HST');
  expect(html).toContain('(416) 555-0100');
  expect(html).toContain('$45.20');
  expect(html).toContain('calendar.google.com');
  expect(html).toContain('/pay/ics?t=x');
  expect(html).not.toContain('http-equiv="refresh"');
});

test('not confirmed yet: says so and reloads itself', () => {
  const html = pages.confirmationPage(SHOP, { ...BOOKING, payment_status: 'pending' });
  expect(html).toContain('Confirming your payment');
  expect(html).toContain('http-equiv="refresh"');
});

test('no bare div styles (browser extensions inject divs)', () => {
  expect(pages.confirmationPage(SHOP, BOOKING)).not.toMatch(/[}>\s]div\s*\{/);
});

test('shop text is escaped', () => {
  expect(pages.confirmationPage({ ...SHOP, name: '<b>x</b>' }, BOOKING)).not.toContain('<b>x</b>');
});

test('calendar file has the right time in UTC', () => {
  const ics = pages.icsFile(SHOP, BOOKING);
  expect(ics).toContain('DTSTART:20261210T153000Z');
  expect(ics).toContain('DTEND:20261210T161500Z');
  expect(ics).toContain('SUMMARY:Skin Fade at Fade Room');
});
