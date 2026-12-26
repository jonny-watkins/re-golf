-- The seller's two confirmations become rules of the database (plan task 33; rules LIST-09 and LIST-11).
--
-- Until now only the server checked them. A member who wrote to the database directly, not through
-- the site, could list without confirming they are a private seller, without confirming the item is
-- genuine and undamaged, and could choose the time of that confirmation.
--
-- Now, for a new listing made with a member's own access, the database refuses unless the member has
-- confirmed they are a private seller and the listing carries the item confirmation, and it sets the
-- time of that confirmation itself. Writes made with the server's own key are not affected.
--
-- Going back a release: every release since the item confirmation was added (25 December 2026) sends
-- both, so it keeps working. A release older than that could not create listings; no such release has
-- been live. Listings already stored are not touched or checked.
-- Run once, after 20261226130000_sale_final_once_paid.sql.
begin;

create function private.require_listing_confirmations() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if not exists (select 1 from public.profiles where id = new.seller_id and private_seller_at is not null) then
    raise exception 'Confirm that you are selling your own golf equipment as a private individual, not as a business.'
      using errcode = '23514';
  end if;
  if new.genuine_confirmed_at is null then
    raise exception 'Confirm that the item is genuine, not a replica or counterfeit, and has no damage beyond cosmetic wear.'
      using errcode = '23514';
  end if;
  new.genuine_confirmed_at := now();
  return new;
end;
$$;
revoke all on function private.require_listing_confirmations() from public, anon, authenticated;
create trigger listings_confirmations before insert on public.listings
  for each row execute function private.require_listing_confirmations();

commit;
