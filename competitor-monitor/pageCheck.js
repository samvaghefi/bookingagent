'use strict';

/**
 * Fetch a competitor's watched pages and decide which changed (daily intel).
 * Storage is passed in (`store`), so this runs the same in the monitor and in tests:
 *   store.versions(competitorName, key) → stored versions, newest first
 *   store.touch(id)                     → mark a stored version as seen today
 *   store.insert(competitorName, key, hash, text)
 */

const crypto = require('crypto');
const axios = require('axios');
const cheerio = require('cheerio');
const { pagesOf, classifyPage } = require('./pages');

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const dedupe = list => [...new Set(list)];

// Pricing-relevant text (any element whose own text mentions prices or plans)
function extractPricingText($) {
  const pricingKeywords = /\$|\/mo|per month|free|plan|tier|price|pricing|month/i;
  const candidates = [];
  $('*').each((_, el) => {
    if (['script', 'style', 'head', 'noscript', 'svg', 'path'].includes(el.name)) return;
    const text = $(el).clone().children().remove().end().text().trim();
    if (text && pricingKeywords.test(text)) candidates.push(text);
  });
  return dedupe(candidates).join('\n').slice(0, 8000);
}

// Headings, paragraphs and navigation text
function extractMainText($) {
  const parts = [];
  ['h1', 'h2', 'h3', 'p', 'nav'].forEach(tag => {
    $(tag).each((_, el) => {
      const text = $(el).text().trim().replace(/\s+/g, ' ');
      if (text.length > 10) parts.push(text);
    });
  });
  return dedupe(parts).join('\n').slice(0, 8000);
}

async function fetchPageText(url, extractor) {
  const resp = await axios.get(url, {
    timeout: 15000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; BimblyIntelBot/1.0)',
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-CA,en;q=0.9',
    },
    maxRedirects: 5,
  });
  return extractor(cheerio.load(resp.data));
}

// → { pageChanges: [{ label, url, kind, added, removed }], errors: [string] }
async function checkPages(competitor, { store, isFirstRun = false, pause = () => Promise.resolve(), fetchText = fetchPageText } = {}) {
  const pageChanges = [];
  const errors = [];
  for (const page of pagesOf(competitor)) {
    await pause();
    try {
      const text = await fetchText(page.url, page.kind === 'pricing' ? extractPricingText : extractMainText);
      if (!text || text.length < 50) throw new Error('page had almost no readable text');
      const hash = sha256(text);
      const verdict = classifyPage(await store.versions(competitor.name, page.key), hash, text);
      if (verdict.action === 'same' || verdict.action === 'seen-before') await store.touch(verdict.id);
      else await store.insert(competitor.name, page.key, hash, text);
      if (verdict.action === 'new' && verdict.meaningful && !isFirstRun) {
        pageChanges.push({ label: page.label, url: page.url, kind: page.kind, added: verdict.diff.added.slice(0, 12), removed: verdict.diff.removed.slice(0, 12) });
      }
    } catch (err) {
      errors.push(`${page.label} (${page.url}) check failed: ${err.message}`);
    }
  }
  return { pageChanges, errors };
}

module.exports = { checkPages, fetchPageText, extractPricingText, extractMainText, sha256 };
