-- Market research in the admin console: keep the deep research reports
-- (competitor-monitor/researchReport.js) next to the daily intel reports.
-- Existing rows are all daily reports.
alter table competitor_report_log add column if not exists report_type text not null default 'daily';
alter table competitor_report_log drop constraint if exists competitor_report_log_report_type_check;
alter table competitor_report_log add constraint competitor_report_log_report_type_check check (report_type in ('daily', 'research'));
create index if not exists competitor_report_log_run_date_idx on competitor_report_log (run_date desc, created_at desc);
