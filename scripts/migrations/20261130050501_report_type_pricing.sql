-- Applied 2026-11-30. Pricing comparison reports (competitor-monitor/pricingReport.js)
-- are saved next to the daily intel and research reports.
alter table competitor_report_log drop constraint if exists competitor_report_log_report_type_check;
alter table competitor_report_log add constraint competitor_report_log_report_type_check check (report_type in ('daily', 'research', 'pricing'));
