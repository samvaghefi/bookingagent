#!/usr/bin/env node
'use strict';

/**
 * Which database migrations have been applied?
 *
 *   node scripts/migration-status.js
 *
 * Files: scripts/migrations/<version>_<name>.sql. A file counts as applied when
 * Supabase's migration history (supabase_migrations.schema_migrations, read via
 * public.applied_migrations()) has a migration with the same NAME. Exits 1 if
 * any file is not applied yet. Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 *
 * New migration: apply it with Supabase (MCP apply_migration or `supabase db push`)
 * using a snake_case name, then save the SQL here as <version>_<that name>.sql,
 * with the version Supabase gave it (list_migrations).
 */

require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');
const { migrationFiles } = require('./migrationFiles');

async function main() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.SUPABASE_URL || !key) {
    console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (in .env).');
    process.exit(2);
  }
  const supabase = createClient(process.env.SUPABASE_URL, key);
  const { data, error } = await supabase.rpc('applied_migrations');
  if (error) throw error;

  const applied = new Set(data.map(m => m.name));
  const files = migrationFiles();
  const pending = files.filter(f => !applied.has(f.name));
  for (const f of files) console.log(`${applied.has(f.name) ? '✓' : '✗ NOT APPLIED'}  ${f.file}`);
  const noFile = data.filter(m => !files.some(f => f.name === m.name));
  if (noFile.length) console.log(`\nApplied in Supabase with no file of their own (part of another file): ${noFile.map(m => m.name).join(', ')}`);
  console.log(`\n${files.length - pending.length}/${files.length} applied`);
  process.exit(pending.length ? 1 : 0);
}

main().catch(err => { console.error(err.message); process.exit(2); });
