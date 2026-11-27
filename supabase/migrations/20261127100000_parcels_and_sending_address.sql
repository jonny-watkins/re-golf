-- Groundwork for in-app postage labels (Sendcloud):
--   1. Each listing has a parcel size, so postage can be priced and services that can carry
--      long golf clubs chosen. Existing listings get the usual size for their category.
--   2. Sellers keep a private sending address, printed on labels as where the parcel comes from.
begin;

-- 1. Parcel size ------------------------------------------------------------------------------
alter table public.listings add column parcel_size text
  check (parcel_size in ('club', 'long', 'set'));
update public.listings set parcel_size = case
  when category in ('Drivers', 'Woods') then 'long'
  when category = 'Bags & gear' then 'set'
  else 'club' end;
grant insert (parcel_size), update (parcel_size) on public.listings to authenticated;

-- 2. Seller sending address --------------------------------------------------------------------
create table public.seller_addresses (
  seller_id uuid primary key references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 70),
  line1 text not null check (char_length(btrim(line1)) between 2 and 70),
  line2 text not null default '' check (char_length(line2) <= 70),
  city text not null check (char_length(btrim(city)) between 2 and 40),
  postcode text not null check (postcode ~ '^[A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2}$'),
  phone text not null default '' check (phone = '' or phone ~ '^(\+44|0)[0-9]{9,10}$'),
  updated_at timestamptz not null default now()
);
alter table public.seller_addresses enable row level security;
revoke all on public.seller_addresses from public, anon, authenticated;
grant select, insert, update, delete on public.seller_addresses to authenticated;
grant all on public.seller_addresses to service_role;
create policy seller_addresses_read on public.seller_addresses for select to authenticated
  using (seller_id = (select auth.uid()));
create policy seller_addresses_add on public.seller_addresses for insert to authenticated
  with check (seller_id = (select auth.uid()));
create policy seller_addresses_change on public.seller_addresses for update to authenticated
  using (seller_id = (select auth.uid())) with check (seller_id = (select auth.uid()));
create policy seller_addresses_remove on public.seller_addresses for delete to authenticated
  using (seller_id = (select auth.uid()));

commit;
