-- NOT APPLIED (needs the user's OK: it deletes ~4,000 duplicate rows). Optional tidy-up;
-- the monitor works without it (it reads the newest rows only, and pages whose URL changed
-- use `rebaselined` keys instead of the second delete below).
-- Daily intel page snapshots: one row per distinct version of a page.
-- Until now getSnapshot() used maybeSingle(), which errored once a page had 2+ rows, so the
-- monitor saved a new row every run (~250 per page since March) and never reported a page
-- change. Keep the most recent row of each distinct version (history of versions kept).
with ranked as (
  select id, row_number() over (
    partition by competitor_name, snapshot_type, content_hash
    order by coalesce(updated_at, created_at) desc, id
  ) as rn
  from public.competitor_snapshots
  where guid is null
)
delete from public.competitor_snapshots s using ranked r where s.id = r.id and r.rn > 1;

-- Pages whose watched URL changed on 2026-11-29 start a fresh baseline
-- (Square pricing → /appointments/pricing; Booksy → biz.booksy.com).
delete from public.competitor_snapshots
where guid is null and (
  (competitor_name = 'Square Appointments' and snapshot_type = 'pricing') or
  (competitor_name = 'Booksy' and snapshot_type in ('main', 'pricing'))
);

create index if not exists competitor_snapshots_page_idx
  on public.competitor_snapshots (competitor_name, snapshot_type, updated_at desc) where guid is null;
