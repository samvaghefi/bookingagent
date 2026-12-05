-- Applied 2026-11-29. Bimbly admin console (/admin): sign-in accounts, a log of
-- every AI phone call with its Vapi cost, and a flag to leave test shops out of totals.
create table if not exists public.admin_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(btrim(email))),
  password_hash text not null,
  password_changed_at timestamptz not null default now(),
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.admin_accounts enable row level security;

create table if not exists public.call_log (
  call_id text primary key,
  business_id uuid references public.businesses(id) on delete set null,
  assistant_id text,
  customer_number text,
  started_at timestamptz,
  ended_at timestamptz,
  duration_seconds numeric not null default 0,
  ended_reason text,
  vapi_cost_usd numeric not null default 0,
  cost_breakdown jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists call_log_business_started_idx on public.call_log (business_id, started_at);
alter table public.call_log enable row level security;

alter table public.businesses add column if not exists admin_exclude boolean not null default false;
-- No policies: only the server (service role) reads or writes these.
