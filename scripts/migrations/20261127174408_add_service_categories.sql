-- Service categories for the booking page and Settings → Services.
-- category: top-level group ("Cut & Finish"); subcategory: optional group inside it
-- ("Women's Cut & Finish"); sort_order: menu order (lower first, NULL last).
-- All optional: services without a category show as before.
ALTER TABLE services
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS subcategory text,
  ADD COLUMN IF NOT EXISTS sort_order integer;
