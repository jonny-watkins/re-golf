-- Replicas and damaged clubs are refused (plan Decision "What may be listed", 25 December 2026).
-- When listing, the seller confirms the item is genuine and has no damage beyond cosmetic wear.
-- The server refuses a new listing without that confirmation and keeps the time it was given here,
-- as a record if the item is later reported or disputed.
--
-- The column is optional in the database so that listings made before this change, and the
-- previous release of the site (which does not send it), keep working. A seller can set it when
-- creating a listing and cannot change it afterwards.
begin;

alter table public.listings add column genuine_confirmed_at timestamptz;
grant insert (genuine_confirmed_at) on public.listings to authenticated;

commit;
