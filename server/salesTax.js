'use strict';

/**
 * Canadian sales tax on online payments, by the shop's province (businesses.province,
 * a 2-letter code from signup). Menu prices are before tax.
 *
 * - HST provinces: one combined tax.
 * - Quebec: GST + QST.
 * - Everywhere else: GST only. BC, Saskatchewan and Manitoba PST is not added:
 *   hair and nail services are believed to be exempt there (to confirm with an accountant).
 *
 * A shop that isn't registered for GST/HST (a small supplier, under $30,000 a year)
 * must not charge it: businesses.collect_sales_tax = false.
 */
const GST = { label: 'GST', rate: 0.05 };
const RATES = {
  ON: [{ label: 'HST', rate: 0.13 }],
  NS: [{ label: 'HST', rate: 0.14 }],
  NB: [{ label: 'HST', rate: 0.15 }],
  NL: [{ label: 'HST', rate: 0.15 }],
  PE: [{ label: 'HST', rate: 0.15 }],
  QC: [GST, { label: 'QST', rate: 0.09975 }],
};

function taxRates(business) {
  if (!business || business.collect_sales_tax === false) return [];
  const prov = String(business.province || '').trim().toUpperCase();
  if (!prov) return [];
  return RATES[prov] || [GST];
}

// subtotal in cents → [{ label, rate, cents }]
function taxLines(business, subtotalCents) {
  return taxRates(business).map(t => ({ ...t, cents: Math.round(subtotalCents * t.rate) }));
}

// "HST 13%", "QST 9.975%"
function rateLabel(t) {
  return `${t.label} ${+(t.rate * 100).toFixed(3)}%`;
}

module.exports = { taxRates, taxLines, rateLabel };
