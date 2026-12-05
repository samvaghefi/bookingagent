-- Sales tax on online payments (server/salesTax.js). Applied 2026-12-01 through
-- Supabase; this file was recovered from supabase_migrations on 2026-12-04.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS collect_sales_tax boolean NOT NULL DEFAULT true;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS tax_amount integer;
