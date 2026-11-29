'use strict';

/**
 * serviceMenu — how a shop's services are ordered and grouped for display.
 *
 *   category     top-level group, e.g. "Cut & Finish"      (optional)
 *   subcategory  group inside a category, e.g. "Women's Cut & Finish" (optional)
 *   sort_order   menu order, lower first; services without one go last, by name
 *
 * Only for display (booking page, dashboard). The voice AI and bookings always
 * use the full service name, so names stay unique and unchanged.
 */

const OTHER = 'Other services';

function cleanLabel(value) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || null;
}

function sortServices(services) {
  return [...(services || [])].sort((a, b) => {
    const ao = Number.isFinite(a.sort_order) ? a.sort_order : Infinity;
    const bo = Number.isFinite(b.sort_order) ? b.sort_order : Infinity;
    if (ao !== bo) return ao - bo;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

const norm = s => String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

// Name shown inside a sub-category: "Women's Cut & Finish – Senior Stylist" under
// "Women's Cut & Finish" → "Senior Stylist". A name that is just the sub-category → "Standard".
function optionLabel(service) {
  const name = String(service.name || '').trim();
  const sub = cleanLabel(service.subcategory);
  if (!sub || !norm(name).startsWith(norm(sub))) return name;
  const rest = name.slice(sub.length).replace(/^[\s–—\-:,/|·]+/, '').replace(/^\((.*)\)$/, '$1').trim();
  return rest || 'Standard';
}

/**
 * Group services for display.
 * Returns { categorized, categories: [{ name, count, entries }] } where each entry is
 *   { type: 'service', service, label } or { type: 'group', name, services: [{ service, label }] }.
 * Categories and groups keep the order of their first service. Services without a
 * category go last under "Other services" (or alone, uncategorized, if none have one).
 */
function buildMenu(services) {
  const sorted = sortServices(services);
  const categorized = sorted.some(s => cleanLabel(s.category));
  const byCat = new Map();
  for (const s of sorted) {
    const cat = cleanLabel(s.category) || (categorized ? OTHER : '');
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(s);
  }
  // "Other services" always last
  const names = [...byCat.keys()].sort((a, b) => (a === OTHER) - (b === OTHER));

  const categories = names.map(name => {
    const entries = [];
    const groups = new Map();
    for (const s of byCat.get(name)) {
      const sub = cleanLabel(s.subcategory);
      if (!sub) { entries.push({ type: 'service', service: s, label: s.name }); continue; }
      const key = norm(sub);
      if (!groups.has(key)) {
        const group = { type: 'group', name: sub, services: [] };
        groups.set(key, group);
        entries.push(group);
      }
      groups.get(key).services.push({ service: s, label: optionLabel(s) });
    }
    // A sub-category with a single service reads better as that service on its own
    const flat = entries.map(e => (e.type === 'group' && e.services.length === 1
      ? { type: 'service', service: e.services[0].service, label: e.services[0].service.name }
      : e));
    return { name, count: byCat.get(name).length, entries: flat };
  });

  return { categorized, categories };
}

// "Women's Cut & Finish – Stylist + Permanent Colour – Regrowth" → both names.
// Several services in one visit are joined with " + " (booking page and voice AI).
// A shop's own name can contain " + " too ("Shellac Manicure + Shellac Pedicure"), so
// pass the menu's names as knownNames: the longest run of pieces that is a menu name
// stays whole, and only the rest is split. Without knownNames every " + " splits.
function splitServiceNames(service, knownNames) {
  const list = Array.isArray(service) ? service : [service];
  const known = new Set((knownNames || []).map(norm).filter(n => / \+ /.test(n)));
  return list.flatMap(s => {
    const parts = String(s == null ? '' : s).split(/\s+\+\s+/).map(p => p.trim());
    if (!known.size || parts.length < 2) return parts;
    const out = [];
    for (let i = 0; i < parts.length;) {
      let j = parts.length;
      while (j > i + 1 && !known.has(norm(parts.slice(i, j).join(' + ')))) j--;
      out.push(parts.slice(i, j).join(' + '));
      i = j;
    }
    return out;
  }).filter(Boolean);
}

// ["Stylist", " stylist ", ""] → ["Stylist"]; empty → null (= everyone)
function cleanList(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const v of value) {
    const c = cleanLabel(v);
    if (c && !seen.has(c.toLowerCase())) { seen.add(c.toLowerCase()); out.push(c); }
  }
  return out.length ? out.slice(0, 50) : null;
}

module.exports = { buildMenu, sortServices, optionLabel, cleanLabel, cleanList, splitServiceNames, OTHER };
