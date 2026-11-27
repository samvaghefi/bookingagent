'use strict';

/**
 * Supabase (PostgREST) returns at most 1000 rows per request, silently.
 * A busy shop has more bookings than that in a few weeks, so any query that
 * reads "all bookings" for stats or exports must page through them.
 *
 *   const { data, error } = await fetchAll(() =>
 *     supabase.from('bookings').select('*').eq('business_id', id).order('appointment_date'));
 *
 * makeQuery must return a NEW query each time (builders can't be reused).
 * Rows are also ordered by id so pages never overlap or skip.
 */
const PAGE = 1000;

async function fetchAll(makeQuery, { pageSize = PAGE, maxRows = 100000 } = {}) {
  const rows = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await makeQuery().order('id', { ascending: true }).range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

module.exports = { fetchAll };
