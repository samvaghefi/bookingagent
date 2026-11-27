'use strict';

const { fetchAll } = require('../../server/fetchAll');

// Fake query builder over an array, capped at 1000 rows like PostgREST
function table(rows) {
  const calls = [];
  const make = () => {
    const q = {
      order: () => q,
      range: (from, to) => { calls.push([from, to]); return Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null }); },
    };
    return q;
  };
  return { make, calls };
}

test('reads past the 1000-row cap', async () => {
  const rows = Array.from({ length: 2345 }, (_, i) => ({ id: i }));
  const t = table(rows);
  const { data, error } = await fetchAll(t.make);
  expect(error).toBeNull();
  expect(data).toHaveLength(2345);
  expect(t.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
});

test('small result: one request', async () => {
  const t = table([{ id: 1 }]);
  expect((await fetchAll(t.make)).data).toEqual([{ id: 1 }]);
  expect(t.calls).toHaveLength(1);
});

test('passes errors through', async () => {
  const q = { order: () => q, range: () => Promise.resolve({ data: null, error: { message: 'boom' } }) };
  expect(await fetchAll(() => q)).toEqual({ data: null, error: { message: 'boom' } });
});
