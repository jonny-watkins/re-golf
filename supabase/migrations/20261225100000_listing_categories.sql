-- What may be listed (plan Decision "What may be listed", 25 December 2026): golf clubs, golf balls
-- and small accessories. Golf bags can no longer be listed.
--   1. Two new categories, Balls and Accessories.
--   2. "Bags & gear" stays an allowed value, so listings made before this change, and the previous
--      release of the site, keep working. A trigger refuses it for any new listing and for any
--      listing being moved into it.
--   3. A small parcel size, for balls and accessories.
begin;

alter table public.listings drop constraint listings_category_check;
alter table public.listings add constraint listings_category_check
  check (category in ('Drivers', 'Irons', 'Putters', 'Wedges', 'Woods', 'Balls', 'Accessories', 'Bags & gear'));

create function private.guard_listing_category() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.category = 'Bags & gear' and (tg_op = 'INSERT' or old.category is distinct from new.category) then
    raise exception 'Golf bags can no longer be listed.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_listing_category() from public, anon, authenticated;
create trigger listings_category_guard before insert or update of category on public.listings
  for each row execute function private.guard_listing_category();

alter table public.listings drop constraint listings_parcel_size_check;
alter table public.listings add constraint listings_parcel_size_check
  check (parcel_size in ('small', 'club', 'long', 'set'));

commit;
