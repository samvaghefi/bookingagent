'use strict';

const { migrationFiles } = require('../../scripts/migrationFiles');

test('every migration file is named <version>_<name>.sql, with unique versions and names', () => {
  const files = migrationFiles();
  expect(files.length).toBeGreaterThan(20);
  for (const f of files) expect(f.name).not.toBeNull(); // bad name → null
  expect(new Set(files.map(f => f.version)).size).toBe(files.length);
  expect(new Set(files.map(f => f.name)).size).toBe(files.length);
});
