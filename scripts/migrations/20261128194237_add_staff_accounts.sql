-- Team member sign-ins (Starter and Pro). The shop owner sets the email and password
-- in Settings → Team; the team member can't change them. One sign-in per team member,
-- linked by name to businesses.team_members. Server only: RLS on, no policies.
CREATE TABLE IF NOT EXISTS staff_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  member_name         text NOT NULL,
  email               text NOT NULL,
  password_hash       text NOT NULL,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  last_login_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS staff_accounts_email_key ON staff_accounts (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS staff_accounts_member_key ON staff_accounts (business_id, lower(member_name));

ALTER TABLE staff_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_accounts FROM anon, authenticated;
