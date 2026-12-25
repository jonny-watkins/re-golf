-- A listing taken off sale stays off sale (rule LIST-12).
--
-- Support takes a listing off sale by archiving it. Members may change a listing's status, and the
-- existing guard only stopped them touching listings that are reserved or sold. So a seller could put
-- a listing that support had removed straight back on sale by writing to the database directly.
-- The site has no "put back on sale" button, so nothing a member can do on the site changes.
-- Orders that are cancelled or expire still put their listing back on sale: those run as the
-- database's own functions, not as a member.
begin;

create or replace function private.guard_listing_status() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Order functions run as their owner; direct client writes run as these roles.
  if current_user in ('anon', 'authenticated') then
    if old.status in ('reserved', 'sold') or new.status in ('reserved', 'sold') then
      raise exception 'This listing is part of an order' using errcode = '42501';
    end if;
    if old.status = 'archived' and new.status <> 'archived' then
      raise exception 'A listing that has been taken off sale cannot be put back. List the item again.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

commit;
