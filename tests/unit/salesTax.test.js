'use strict';
const { taxRates, taxLines, rateLabel } = require('../../server/salesTax');

test('Ontario: HST 13%', () => {
  expect(taxLines({ province: 'ON' }, 3500)).toEqual([{ label: 'HST', rate: 0.13, cents: 455 }]);
});
test('Quebec: GST + QST', () => {
  expect(taxLines({ province: 'qc' }, 10000).map(t => t.cents)).toEqual([500, 998]);
  expect(taxRates({ province: 'QC' }).map(rateLabel)).toEqual(['GST 5%', 'QST 9.975%']);
});
test('Atlantic HST', () => {
  expect(taxRates({ province: 'NS' })[0].rate).toBe(0.14);
  expect(taxRates({ province: 'NB' })[0].rate).toBe(0.15);
});
test('GST-only provinces (PST not added)', () => {
  ['AB', 'BC', 'SK', 'MB', 'YT'].forEach(p => expect(taxRates({ province: p })).toEqual([{ label: 'GST', rate: 0.05 }]));
});
test('no tax when the shop turned it off or has no province', () => {
  expect(taxRates({ province: 'ON', collect_sales_tax: false })).toEqual([]);
  expect(taxRates({})).toEqual([]);
});
