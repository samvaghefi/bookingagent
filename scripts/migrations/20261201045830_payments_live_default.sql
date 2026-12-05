-- Online payments are live (2026-12-01): every new shop gets the Payments tab with live Stripe.
-- Shops still choose to set up Stripe and turn payments/deposits on themselves (off by default).
-- Demo shops keep their own setting (Fade Room 'test'; Framar Salon and Minh Nail Bar hidden).
ALTER TABLE businesses ALTER COLUMN payments_mode SET DEFAULT 'live';
UPDATE businesses SET payments_mode = 'live'
WHERE payments_mode IS NULL
  AND lower(email) NOT IN ('demo@bimblyai.com', 'naildemo@bimblyai.com', 'faderoom@bimblyai.com');
