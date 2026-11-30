'use strict';

/**
 * Which pages the daily intel watches per competitor, and when a page "changed".
 *
 * Each competitor has url (home) and optionally pricingUrl, plus `pages` for extra
 * pages (AI receptionist pages, add-ons, …). Snapshot keys stay 'main' and 'pricing'
 * for the first two (history kept since March), `page:<url>` for the rest.
 *
 * competitor_snapshots keeps ONE row per distinct version of a page (not one per
 * run). A page counts as changed only when today's text is a version not seen in
 * the last VERSION_MEMORY_DAYS, so sites that rotate between two versions (A/B
 * tests: Booksy, Vagaro, Mindbody did this in Nov 2026) don't alert every flip.
 * Tiny edits ("Cookie policy", a city name) are ignored unless they touch a price.
 */

const VERSION_MEMORY_DAYS = 90;
const MIN_CHANGED_CHARS = 40;
const PRICE = /(?:[$€£]\s?\d|\d\s?(?:\$|€|£)|\/\s?mo\b|per (?:month|user|location)|\bfree\b|%)/i;

function pagesOf(competitor) {
  if (competitor.fetchPages === false) return [];
  // `rebaselined` lists 'main'/'pricing' whose URL changed: their old history belongs to
  // another page, so they're keyed by URL and start fresh (no false "changed" alert)
  const fresh = new Set(competitor.rebaselined || []);
  const keyFor = (legacy, url) => (fresh.has(legacy) ? `page:${url}` : legacy);
  const pages = [{ key: keyFor('main', competitor.url), label: 'Home page', url: competitor.url, kind: 'content' }];
  if (competitor.pricingUrl && competitor.pricingUrl !== competitor.url) {
    pages.push({ key: keyFor('pricing', competitor.pricingUrl), label: 'Pricing page', url: competitor.pricingUrl, kind: 'pricing' });
  }
  for (const p of competitor.pages || []) {
    pages.push({ key: `page:${p.url}`, label: p.label, url: p.url, kind: p.kind === 'pricing' ? 'pricing' : 'content' });
  }
  return pages;
}

// Lines added and removed between two snapshot texts (order ignored)
function lineDiff(oldText, newText) {
  const norm = t => String(t || '').split('\n').map(l => l.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const a = norm(oldText);
  const b = norm(newText);
  const inA = new Set(a);
  const inB = new Set(b);
  return {
    added: [...new Set(b.filter(l => !inA.has(l)))],
    removed: [...new Set(a.filter(l => !inB.has(l)))],
  };
}

// Worth reporting? Enough text changed, or a price/plan line changed.
function isMeaningful({ added, removed }) {
  const lines = [...added, ...removed];
  if (!lines.length) return false;
  if (lines.some(l => PRICE.test(l))) return true;
  return lines.join('').length >= MIN_CHANGED_CHARS;
}

/**
 * What to do with today's text, given the stored versions of this page
 * (newest first: [{ id, content_hash, content_text, updated_at }]).
 *   { action: 'baseline' }                 never seen this page: store, no alert
 *   { action: 'same', id }                 same as the latest version: touch it
 *   { action: 'seen-before', id }          an older version came back: touch it, no alert
 *   { action: 'new', diff, meaningful }    a new version: store it; alert if meaningful
 */
function classifyPage(versions, hash, text, now = new Date()) {
  if (!versions || !versions.length) return { action: 'baseline' };
  const latest = versions[0];
  if (latest.content_hash === hash) return { action: 'same', id: latest.id };
  const cutoff = now.getTime() - VERSION_MEMORY_DAYS * 86400000;
  const old = versions.find(v => v.content_hash === hash && new Date(v.updated_at).getTime() >= cutoff);
  if (old) return { action: 'seen-before', id: old.id };
  const diff = lineDiff(latest.content_text, text);
  return { action: 'new', diff, meaningful: isMeaningful(diff) };
}

module.exports = { pagesOf, lineDiff, isMeaningful, classifyPage, VERSION_MEMORY_DAYS };
