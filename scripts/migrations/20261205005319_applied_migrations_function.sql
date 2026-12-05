-- Lets scripts/migration-status.js (service role key) see which migrations
-- Supabase has applied. Names only; no other access to supabase_migrations.
create or replace function public.applied_migrations()
returns table (version text, name text)
language sql
security definer
set search_path = ''
as $$
  select version, name from supabase_migrations.schema_migrations order by version
$$;
revoke all on function public.applied_migrations() from public, anon, authenticated;
grant execute on function public.applied_migrations() to service_role;
