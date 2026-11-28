-- Security fixes from the Supabase advisors (2026-11-27)
-- The server uses the secret key, which bypasses RLS, so none of this changes the app.

-- 1. walk_in_queue had RLS off: anyone with the public (anon) key could read,
--    change or delete walk-in names and phone numbers. Same rule as every other table.
ALTER TABLE public.walk_in_queue ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "No direct access" ON public.walk_in_queue;
CREATE POLICY "No direct access" ON public.walk_in_queue FOR ALL USING (false);

-- 2. Index for the business_id foreign key (every queue query filters on it)
CREATE INDEX IF NOT EXISTS walk_in_queue_business_id_idx ON public.walk_in_queue (business_id);

-- 3. Fixed search_path on the updated_at trigger function
ALTER FUNCTION public.update_updated_at_column() SET search_path = '';
