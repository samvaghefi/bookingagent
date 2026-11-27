-- When a booking was cancelled from the dashboard (status becomes 'cancelled').
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
