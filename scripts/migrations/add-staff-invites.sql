-- Team member invites (2026-11-30): an owner can invite a team member by email
-- without setting a password, so password_hash is empty until they set one.
ALTER TABLE staff_accounts ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE staff_accounts ADD COLUMN IF NOT EXISTS invite_sent_at timestamptz;
