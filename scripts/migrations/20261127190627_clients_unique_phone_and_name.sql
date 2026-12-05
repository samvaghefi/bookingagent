-- Several people can share a phone (a parent booking for kids, a couple), so a
-- client is unique per shop by phone AND name, not phone alone.
-- Applied 2026-11-27.
CREATE UNIQUE INDEX IF NOT EXISTS clients_business_phone_name_key
  ON public.clients (business_id, phone, lower(btrim(name)));
ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_business_id_phone_key;
