// Clients (the shop's CRM): one row per customer per shop, matched by phone and name
// (several people can share a phone).
//
// Phone numbers arrive in different shapes depending on where the booking came
// from ("+16475551234" from calls, "16475551234" from the booking page,
// "647 555 1234" typed by hand), so matching is done on the digits, never on
// the raw string. New clients are stored as +1XXXXXXXXXX when possible.

const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

// Comparable key: digits only, North American numbers without the leading 1
function phoneKey(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') return d.slice(1);
  return d;
}

// Storage format: +1XXXXXXXXXX for North American numbers, else as given (trimmed)
function toE164(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return String(phone || '').trim();
}

// Every spelling the same number may have been saved under
function phoneVariants(phone) {
  const raw = String(phone || '').trim();
  const key = phoneKey(phone);
  const set = new Set([raw, key]);
  if (key.length === 10) ['1' + key, '+1' + key].forEach(v => set.add(v));
  return [...set].filter(Boolean);
}

// ── Names: one phone can belong to several people (a parent booking for kids,
// a couple sharing a number), so clients are matched on phone AND name. ───────
function nameTokens(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/['-]/g, '').split(/\s+/).filter(Boolean);
}

// Same person? "Sam" = "Sam Smith" (shorter name contained in the longer one),
// "Sam Daniel" = "Sam Daniels", "Alice J" = "Alice James", but "Sam Smith" ≠ "Sam Daniels"
function sameName(a, b) {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // equal, an initial ("J" = "James"), or one word starting the other ("Daniel" = "Daniels")
  const word = (x, y) => x === y || ((Math.min(x.length, y.length) >= 3 || Math.min(x.length, y.length) === 1) && (x.startsWith(y) || y.startsWith(x)));
  return short.every((t, i) => long.some((u, j) => word(t, u) && (i > 0 || j === 0)));
}

/**
 * Which client each booking belongs to. Bookings are matched by phone; when
 * several clients share that phone, by name (else the earliest client).
 * Returns Map(clientId → bookings[]).
 */
function bookingsByClient(clients, bookings) {
  const byPhone = new Map();
  for (const c of clients || []) {
    const key = phoneKey(c.phone);
    if (!key) continue;
    if (!byPhone.has(key)) byPhone.set(key, []);
    byPhone.get(key).push(c);
  }
  for (const list of byPhone.values()) list.sort((x, y) => String(x.created_at || '').localeCompare(String(y.created_at || '')));
  const out = new Map((clients || []).map(c => [c.id, []]));
  for (const b of bookings || []) {
    const list = byPhone.get(phoneKey(b.customer_phone));
    if (!list) continue;
    const owner = list.length === 1 ? list[0] : (list.find(c => sameName(c.name, b.customer_name)) || list[0]);
    out.get(owner.id).push(b);
  }
  return out;
}

// Bookings that never happened don't count as visits
const NOT_A_VISIT = new Set(['cancelled', 'no-show']);

// Visits, last visit, favourite service and team member, per client id.
// today (YYYY-MM-DD, shop time zone): when given, upcoming bookings aren't visits yet.
function statsByClient(clients, bookings, today = null) {
  const result = {};
  for (const [id, all] of bookingsByClient(clients, bookings)) {
    const list = all.filter(b => !NOT_A_VISIT.has(b.status) && (!today || !b.appointment_date || b.appointment_date <= today));
    const services = {}, barbers = {};
    let last = null;
    for (const b of list) {
      if (b.appointment_date && (!last || b.appointment_date > last)) last = b.appointment_date;
      const svc = Array.isArray(b.service_ids) ? b.service_ids[0] : null;
      if (svc) services[svc] = (services[svc] || 0) + 1;
      if (b.preferred_barber) barbers[b.preferred_barber] = (barbers[b.preferred_barber] || 0) + 1;
    }
    const top = o => Object.keys(o).sort((x, y) => o[y] - o[x])[0] || null;
    result[id] = { visit_count: list.length, last_visit: last, preferred_service: top(services), preferred_barber: top(barbers) };
  }
  return result;
}

// Make sure this customer is in the shop's client list: an existing client with
// the same phone and the same name is reused, otherwise a new one is added.
// Never overwrites a client the shop already has (they may have edited the name
// or notes). Never throws: a booking must not fail because of the CRM.
async function ensureClient(businessId, { name, phone }) {
  const cleanName = String(name || '').trim();
  if (!businessId || !cleanName || phoneKey(phone).length < 7) return null;
  try {
    const { data: existing, error: findErr } = await supabase
      .from('clients')
      .select('id, name')
      .eq('business_id', businessId)
      .in('phone', phoneVariants(phone));
    if (findErr) throw findErr;
    const match = (existing || []).find(c => sameName(c.name, cleanName));
    if (match) return match;

    const { data: created, error } = await supabase
      .from('clients')
      .insert({ business_id: businessId, name: cleanName.slice(0, 100), phone: toE164(phone) })
      .select('id')
      .single();
    if (error && error.code !== '23505') throw error; // 23505 = added at the same moment
    return created || null;
  } catch (err) {
    console.warn('⚠️  Could not add client (non-blocking):', err.message);
    return null;
  }
}

module.exports = { phoneKey, toE164, phoneVariants, ensureClient, sameName, bookingsByClient, statsByClient };
