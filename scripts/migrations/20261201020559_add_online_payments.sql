-- Online payments through Stripe Connect (Express accounts, direct charges).
-- The money is charged on the shop's own Stripe account; Stripe takes its fee and
-- pays the shop's bank. Bimbly never holds it. No-show deposits use the same account.

ALTER TABLE businesses
  -- null = feature not available to this shop; 'test' = Stripe sandbox keys; 'live' = live keys
  ADD COLUMN IF NOT EXISTS payments_mode text CHECK (payments_mode IN ('test', 'live')),
  ADD COLUMN IF NOT EXISTS stripe_connect_account_id text,
  -- 'pending' (not finished), 'review' (submitted, Stripe checking), 'active' (can take payments)
  ADD COLUMN IF NOT EXISTS stripe_connect_status text,
  ADD COLUMN IF NOT EXISTS online_payment text NOT NULL DEFAULT 'off' CHECK (online_payment IN ('off', 'optional', 'required'));

CREATE UNIQUE INDEX IF NOT EXISTS businesses_stripe_connect_account_id_key
  ON businesses (stripe_connect_account_id) WHERE stripe_connect_account_id IS NOT NULL;

ALTER TABLE bookings
  -- none | pay_in_person | pending | paid | refunded
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS payment_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_amount integer,            -- cents
  ADD COLUMN IF NOT EXISTS stripe_checkout_session_id text,
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS deposit_payment_intent_id text,
  -- the connected account the saved card / payment belongs to
  ADD COLUMN IF NOT EXISTS stripe_account_id text;

-- Fade Room (demo shop) is the only shop with payments, in Stripe test mode
UPDATE businesses SET payments_mode = 'test' WHERE email = 'faderoom@bimblyai.com';
