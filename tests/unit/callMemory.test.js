'use strict';

const mem = require('../../server/callMemory');
const { splitServiceNames } = require('../../server/serviceMenu');

beforeEach(() => { mem._setDb(null); mem._calls.clear(); });

test('remembers the last free slot per call', async () => {
  await mem.rememberAvailable('call-1', { date: '2026-11-30', time: '10:00', service: 'Cut' });
  await mem.rememberAvailable('call-2', { date: '2026-12-01', time: '09:30' });
  expect(await mem.confirmedSlot('call-1')).toEqual({ date: '2026-11-30', time: '10:00', service: 'Cut', preferredBarber: null });
  expect((await mem.confirmedSlot('call-2')).date).toBe('2026-12-01');
  expect(await mem.confirmedSlot('call-3')).toBeNull();
});

test('needs a date and a time', async () => {
  await mem.rememberAvailable('call-4', { date: '2026-11-30' });
  expect(await mem.confirmedSlot('call-4')).toBeNull();
});

test('counts failed booking attempts per call', async () => {
  expect(await mem.countFailedBooking('call-5')).toBe(1);
  expect(await mem.countFailedBooking('call-5')).toBe(2);
  expect(await mem.countFailedBooking('call-6')).toBe(1);
});

test('no call id: nothing stored', async () => {
  await mem.rememberAvailable(undefined, { date: '2026-11-30', time: '10:00' });
  expect(await mem.confirmedSlot(undefined)).toBeNull();
  expect(mem._calls.size).toBe(0);
});

test('caller details: keeps name, phone and a real note; "none" is ignored', async () => {
  await mem.rememberCaller('c', { customerName: ' Dave Smith ', specialRequests: 'none' });
  await mem.rememberCaller('c', { customerPhone: '6475551234' });
  expect(await mem.callerDetails('c')).toEqual({ name: 'Dave Smith', phone: '6475551234' });
});

test('old calls expire after 2 hours', async () => {
  await mem.rememberAvailable('old', { date: '2026-11-30', time: '10:00' });
  mem._calls.get('old').at -= 3 * 60 * 60 * 1000;
  await mem.confirmedSlot('new'); // any access sweeps expired entries
  expect(mem._calls.has('old')).toBe(false);
});

// A tiny stand-in for the supabase client: one call_memory table in a Map
function fakeDb({ failReads = false, failWrites = false } = {}) {
  const rows = new Map();
  const db = {
    rows,
    from(table) {
      expect(table).toBe('call_memory');
      return {
        select() {
          return { eq: (_col, id) => ({ maybeSingle: async () => (failReads ? { data: null, error: new Error('down') } : { data: rows.get(id) || null, error: null }) }) };
        },
        async upsert(row) {
          if (failWrites) return { error: new Error('down') };
          rows.set(row.call_id, { ...row });
          return { error: null };
        },
        delete() {
          return {
            eq: async (_col, id) => { rows.delete(id); return { error: null }; },
            lt: async (_col, cutoff) => { for (const [id, r] of rows) if (r.updated_at < cutoff) rows.delete(id); return { error: null }; },
          };
        },
      };
    },
  };
  return db;
}

describe('stored in the database', () => {
  let errSpy;
  beforeEach(() => { errSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => errSpy.mockRestore());

  test('survives a restart: another server process reads what this one saved', async () => {
    const db = fakeDb();
    mem._setDb(db);
    await mem.rememberAvailable('call-a', { date: '2026-12-02', time: '11:00', service: "Men's Haircut", preferredBarber: 'Jason Lee' });
    await mem.rememberCaller('call-a', { customerName: 'Dave Smith' });
    await mem.countFailedBooking('call-a');

    mem._calls.clear(); // the in-process copy is gone (redeploy / other instance)
    expect(await mem.confirmedSlot('call-a')).toEqual({ date: '2026-12-02', time: '11:00', service: "Men's Haircut", preferredBarber: 'Jason Lee' });
    expect(await mem.callerDetails('call-a')).toEqual({ name: 'Dave Smith' });
    expect(await mem.countFailedBooking('call-a')).toBe(2);
    expect(db.rows.get('call-a').failed_bookings).toBe(2);
  });

  test('the database wins over a stale in-process copy', async () => {
    const db = fakeDb();
    mem._setDb(db);
    await mem.rememberAvailable('call-b', { date: '2026-12-02', time: '11:00' });
    // another instance moved the slot
    db.rows.set('call-b', { ...db.rows.get('call-b'), confirmed: { date: '2026-12-02', time: '14:30', service: null, preferredBarber: null } });
    expect((await mem.confirmedSlot('call-b')).time).toBe('14:30');
  });

  test('rows older than 2 hours are treated as empty', async () => {
    const db = fakeDb();
    mem._setDb(db);
    db.rows.set('call-c', { call_id: 'call-c', confirmed: { date: '2026-12-02', time: '11:00' }, caller: { name: 'Old' }, failed_bookings: 4,
      updated_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() });
    expect(await mem.confirmedSlot('call-c')).toBeNull();
    expect(await mem.countFailedBooking('call-c')).toBe(1);
  });

  test('database down: falls back to the in-process copy, never throws', async () => {
    mem._setDb(fakeDb({ failReads: true, failWrites: true }));
    await mem.rememberAvailable('call-d', { date: '2026-12-02', time: '11:00' });
    await mem.rememberCaller('call-d', { customerName: 'Aziz Smith' });
    expect((await mem.confirmedSlot('call-d')).time).toBe('11:00');
    expect(await mem.callerDetails('call-d')).toEqual({ name: 'Aziz Smith' });
    expect(errSpy).toHaveBeenCalled();
  });

  test('a database that never answers times out instead of stalling the call', async () => {
    jest.useFakeTimers();
    const hang = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => new Promise(() => {}) }) }) }) };
    mem._setDb(hang);
    const p = mem.confirmedSlot('call-e');
    jest.advanceTimersByTime(2500);
    await expect(p).resolves.toBeNull();
    jest.useRealTimers();
  });

  test('forget deletes the row', async () => {
    const db = fakeDb();
    mem._setDb(db);
    await mem.rememberAvailable('call-f', { date: '2026-12-02', time: '11:00' });
    await mem.forget('call-f');
    expect(db.rows.has('call-f')).toBe(false);
  });
});

test('splitServiceNames: " + " joins several services', () => {
  expect(splitServiceNames("Women's Cut & Finish – Stylist + Permanent Colour – Regrowth")).toEqual(["Women's Cut & Finish – Stylist", 'Permanent Colour – Regrowth']);
  expect(splitServiceNames(['A + B', 'C'])).toEqual(['A', 'B', 'C']);
  expect(splitServiceNames('Hi/Low+lights')).toEqual(['Hi/Low+lights']);
  expect(splitServiceNames(null)).toEqual([]);
});

test('splitServiceNames: a menu name with " + " in it stays whole', () => {
  const menu = ['Shellac Manicure + Shellac Pedicure', 'Shellac Manicure', 'Gel Polish', 'Brows'];
  // the bundle alone
  expect(splitServiceNames('Shellac Manicure + Shellac Pedicure', menu)).toEqual(['Shellac Manicure + Shellac Pedicure']);
  // bundle joined with other services, either side
  expect(splitServiceNames('Brows + Shellac Manicure + Shellac Pedicure + Gel Polish', menu))
    .toEqual(['Brows', 'Shellac Manicure + Shellac Pedicure', 'Gel Polish']);
  // case / spacing differences still match
  expect(splitServiceNames('shellac manicure  +  shellac pedicure', menu)).toEqual(['shellac manicure + shellac pedicure']);
  // arrays (dashboard edit) keep a bundle whole
  expect(splitServiceNames(['Shellac Manicure + Shellac Pedicure', 'Brows'], menu)).toEqual(['Shellac Manicure + Shellac Pedicure', 'Brows']);
  // no bundle on the menu → normal split
  expect(splitServiceNames('Shellac Manicure + Gel Polish', menu)).toEqual(['Shellac Manicure', 'Gel Polish']);
  // empty menu → old behaviour
  expect(splitServiceNames('Shellac Manicure + Shellac Pedicure', [])).toEqual(['Shellac Manicure', 'Shellac Pedicure']);
});
