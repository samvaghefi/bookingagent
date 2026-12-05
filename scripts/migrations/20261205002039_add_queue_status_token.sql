-- Walk-in "your place in line" page (2026-12-04)
-- Each walk-in gets an unguessable token for their live status page (/line/<token>),
-- texted to them when they join. Never the row id: ids would let anyone walk the queue.
-- Older entries have no token (they had no page); nothing else changes.
ALTER TABLE public.walk_in_queue ADD COLUMN IF NOT EXISTS queue_status_token text;
CREATE UNIQUE INDEX IF NOT EXISTS walk_in_queue_status_token_idx
  ON public.walk_in_queue (queue_status_token) WHERE queue_status_token IS NOT NULL;
