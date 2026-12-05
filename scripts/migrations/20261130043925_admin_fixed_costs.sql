-- Admin console: the business's fixed monthly costs (Render, Supabase, SendGrid,
-- Vapi plan, domain, …). Spread over the report period, from started_on (and up to
-- ended_on, if set), and subtracted from profit. Entered in the Fixed costs tab.
create table if not exists public.admin_fixed_costs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  amount numeric(10, 2) not null check (amount >= 0 and amount <= 100000),
  currency text not null default 'CAD' check (currency in ('CAD', 'USD')),
  started_on date not null default current_date,
  ended_on date check (ended_on is null or ended_on >= started_on),
  note text check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.admin_fixed_costs enable row level security;
-- No policies: only the server (service role) reads or writes it.
