-- Admin console: shop health (last dashboard activity) and call quality (what was said).
-- last_seen_at: set by authMiddleware at most once an hour per shop (owner or team member).
alter table businesses add column if not exists last_seen_at timestamptz;

-- From Vapi's end-of-call report / call API. Vapi keeps calls 14 days; this keeps them.
alter table call_log add column if not exists transcript text;
alter table call_log add column if not exists summary text;
alter table call_log add column if not exists recording_url text;
create index if not exists call_log_started_at_idx on call_log (started_at desc);

-- The caller's first line, for the Calls list (Vapi summaries are off on our assistants)
alter table call_log add column if not exists caller_opening text
  generated always as (substring(transcript from '(?:^|\n)User: ([^\n]{1,240})')) stored;
