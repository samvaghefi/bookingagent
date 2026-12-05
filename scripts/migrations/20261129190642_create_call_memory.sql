-- Applied 2026-11-29. What the server has confirmed during one live phone call
-- (slot, caller name, failed booking count), so a redeploy or a second Render
-- instance doesn't lose it mid-call. server/callMemory.js prunes rows older than 2h.
create table if not exists public.call_memory (
  call_id     text primary key,
  confirmed   jsonb,
  caller      jsonb not null default '{}'::jsonb,
  failed_bookings integer not null default 0,
  updated_at  timestamptz not null default now()
);
create index if not exists call_memory_updated_at_idx on public.call_memory (updated_at);
alter table public.call_memory enable row level security;
-- No policies: only the server (service role) reads or writes it.
