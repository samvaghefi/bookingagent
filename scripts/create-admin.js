#!/usr/bin/env node
'use strict';

/**
 * Create a Bimbly admin console account, or set a new password for one.
 *   node scripts/create-admin.js --email hello@bimblyai.com --password '<password>'
 * A new password signs that admin out everywhere. Sign in at /admin/login.
 */
require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const { createClient } = require('@supabase/supabase-js');
const { passwordError } = require('../server/signupValidation');

const args = process.argv.slice(2);
const arg = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

(async () => {
  const email = String(arg('--email') || '').trim().toLowerCase();
  const password = arg('--password');
  if (!email || !password) { console.error('Usage: --email <email> --password <password>'); process.exit(1); }
  const problem = passwordError(password);
  if (problem) { console.error('Password: ' + problem); process.exit(1); }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
  const password_hash = await bcrypt.hash(password, 12);
  const { error } = await supabase.from('admin_accounts')
    .upsert({ email, password_hash, password_changed_at: new Date().toISOString() }, { onConflict: 'email' });
  if (error) { console.error('Failed:', error.message); process.exit(1); }
  console.log(`Admin account ready: ${email}. Sign in at /admin/login`);
})();
