-- Changes from the first-pass legal review (LEGAL_REVIEW.md, 20 Nov 2026):
--   1. Sellers confirm once that they sell as private individuals, not as a business.
--   2. Members can report a listing; support works through the reports.
--   3. Old conversations are deleted after the retention period in the privacy notice.
--   4. Seller tax details for HMRC platform reporting, required before a seller nears the
--      reporting threshold, and the yearly report figures.
--   5. The time a buyer asked for the buyer protection service to start is kept on the order.
begin;

-- 1. Private-seller declaration -------------------------------------------------------------
alter table public.profiles add column private_seller_at timestamptz;

create function public.confirm_private_seller() returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  stamp timestamptz;
begin
  if actor is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update public.profiles set private_seller_at = coalesce(private_seller_at, now())
    where id = actor returning private_seller_at into stamp;
  return stamp;
end;
$$;
revoke all on function public.confirm_private_seller() from public, anon, authenticated;
grant execute on function public.confirm_private_seller() to authenticated;

-- 2. Listing reports -------------------------------------------------------------------------
create table public.listing_reports (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id),
  reporter_id uuid not null references public.profiles(id),
  reason text not null check (reason in ('counterfeit', 'stolen', 'prohibited', 'misleading', 'scam', 'other')),
  details text not null check (char_length(btrim(details)) between 1 and 2000),
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved')),
  created_at timestamptz not null default now(),
  unique (listing_id, reporter_id)
);
create index listing_reports_open on public.listing_reports (created_at) where status = 'open';
alter table public.listing_reports enable row level security;
revoke all on public.listing_reports from public, anon, authenticated;
grant select on public.listing_reports to authenticated;
create policy listing_reports_own on public.listing_reports for select to authenticated
  using (reporter_id = (select auth.uid()));

create function public.report_listing(p_listing uuid, p_reason text, p_details text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item public.listings;
  made public.listing_reports;
begin
  if actor is null or not exists (select 1 from auth.users where id = actor and email_confirmed_at is not null) then
    raise exception 'Confirm your email before reporting a listing' using errcode = '42501';
  end if;
  select * into item from public.listings where id = p_listing and status = 'active';
  if not found then raise exception 'This listing is no longer on sale' using errcode = 'P0002'; end if;
  if item.seller_id = actor then raise exception 'You cannot report your own listing' using errcode = '23514'; end if;
  insert into public.listing_reports (listing_id, reporter_id, reason, details)
    values (p_listing, actor, p_reason, left(btrim(coalesce(p_details, '')), 2000))
    on conflict (listing_id, reporter_id) do nothing
    returning * into made;
  if made.id is null then
    raise exception 'You have already reported this listing' using errcode = '23505';
  end if;
  return jsonb_build_object('id', made.id, 'status', made.status);
end;
$$;
revoke all on function public.report_listing(uuid, text, text) from public, anon, authenticated;
grant execute on function public.report_listing(uuid, text, text) to authenticated;

-- 3. Conversation retention ------------------------------------------------------------------
-- Deletes conversations with no message since p_before, unless a report about them is still
-- open or an order between the same people for the same listing is still under way.
create function public.purge_old_conversations(p_before timestamptz) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
  stale uuid[];
begin
  select coalesce(array_agg(c.id), '{}') into stale from public.conversations c
    where c.created_at < p_before
      and not exists (select 1 from public.messages m where m.conversation_id = c.id and m.created_at >= p_before)
      and not exists (select 1 from public.conversation_reports r where r.conversation_id = c.id and r.status <> 'resolved')
      and not exists (select 1 from public.orders o
        where o.listing_id = c.listing_id and o.buyer_id = c.buyer_id
          and o.status in ('awaiting_payment', 'paid', 'dispatched', 'delivered', 'disputed'));
  delete from public.messages where conversation_id = any(stale);
  get diagnostics removed = row_count;
  delete from public.conversation_reports where conversation_id = any(stale);
  delete from public.conversations where id = any(stale);
  return removed;
end;
$$;
revoke all on function public.purge_old_conversations(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_old_conversations(timestamptz) to service_role;

-- 4. Seller tax details and HMRC platform reporting ------------------------------------------
create table public.seller_tax_details (
  seller_id uuid primary key references public.profiles(id),
  legal_name text not null check (char_length(btrim(legal_name)) between 2 and 100),
  date_of_birth date not null check (date_of_birth > date '1900-01-01'),
  address text not null check (char_length(btrim(address)) between 5 and 300),
  tax_id_type text not null check (tax_id_type in ('nino', 'utr')),
  tax_id text not null check (
    (tax_id_type = 'nino' and tax_id ~ '^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z][0-9]{6}[A-D]$')
    or (tax_id_type = 'utr' and tax_id ~ '^[0-9]{10}$')),
  updated_at timestamptz not null default now()
);
alter table public.seller_tax_details enable row level security;
revoke all on public.seller_tax_details from public, anon, authenticated;
grant select on public.seller_tax_details to authenticated;
create policy seller_tax_details_own on public.seller_tax_details for select to authenticated
  using (seller_id = (select auth.uid()));

-- Sales that count towards the reporting threshold in the current calendar year: paid and not refunded.
create function public.seller_year_sales(p_seller uuid, p_year integer default null)
returns table (sales integer, pence bigint)
language sql stable security definer set search_path = '' as $$
  select count(*)::integer, coalesce(sum(o.item_pence + o.delivery_pence), 0)::bigint
  from public.orders o
  where o.seller_id = p_seller
    and o.paid_at is not null
    and o.funds <> 'refunded'
    and o.status not in ('cancelled', 'expired')
    and extract(year from o.paid_at at time zone 'Europe/London')
      = coalesce(p_year, extract(year from now() at time zone 'Europe/London'));
$$;
revoke all on function public.seller_year_sales(uuid, integer) from public, anon, authenticated;
grant execute on function public.seller_year_sales(uuid, integer) to service_role;

-- True when a seller must add tax details before selling more: close to the legal threshold
-- (30 sales or about 2,000 euros a year), so details are in hand before it is crossed.
create function public.tax_details_needed(p_seller uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.seller_tax_details t where t.seller_id = p_seller)
    and exists (select 1 from public.seller_year_sales(p_seller) s where s.sales >= 25 or s.pence >= 150000);
$$;
revoke all on function public.tax_details_needed(uuid) from public, anon, authenticated;
grant execute on function public.tax_details_needed(uuid) to authenticated, service_role;

create function public.my_tax_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  saved public.seller_tax_details;
  year_sales record;
begin
  if actor is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into saved from public.seller_tax_details where seller_id = actor;
  select * into year_sales from public.seller_year_sales(actor);
  return jsonb_build_object(
    'needed', public.tax_details_needed(actor),
    'saved', saved.seller_id is not null,
    'tax_id_type', saved.tax_id_type,
    'tax_id_last4', right(saved.tax_id, 4),
    'sales', year_sales.sales,
    'pence', year_sales.pence);
end;
$$;
revoke all on function public.my_tax_status() from public, anon, authenticated;
grant execute on function public.my_tax_status() to authenticated;

create function public.save_tax_details(
  p_legal_name text, p_date_of_birth date, p_address text, p_tax_id_type text, p_tax_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  id_value text := upper(regexp_replace(coalesce(p_tax_id, ''), '\s', '', 'g'));
begin
  if actor is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_date_of_birth is null or p_date_of_birth > (now() at time zone 'Europe/London')::date - interval '18 years' then
    raise exception 'Enter your date of birth: sellers must be 18 or over' using errcode = '22023';
  end if;
  insert into public.seller_tax_details (seller_id, legal_name, date_of_birth, address, tax_id_type, tax_id)
    values (actor, btrim(p_legal_name), p_date_of_birth, btrim(p_address), p_tax_id_type, id_value)
    on conflict (seller_id) do update set legal_name = excluded.legal_name, date_of_birth = excluded.date_of_birth,
      address = excluded.address, tax_id_type = excluded.tax_id_type, tax_id = excluded.tax_id, updated_at = now();
  return public.my_tax_status();
exception when check_violation then
  raise exception 'Check your details: the name, address, or National Insurance number or tax reference is not valid' using errcode = '22023';
end;
$$;
revoke all on function public.save_tax_details(text, date, text, text, text) from public, anon, authenticated;
grant execute on function public.save_tax_details(text, date, text, text, text) to authenticated;

-- A seller who needs to add tax details cannot take new orders until they do.
create function public.orders_require_tax_details() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.tax_details_needed(new.seller_id) then
    raise exception 'The seller needs to add their tax details before this item can be bought' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.orders_require_tax_details() from public, anon, authenticated;
create trigger orders_require_tax_details before insert on public.orders
  for each row execute function public.orders_require_tax_details();

-- Yearly figures for the HMRC report: every seller paid in the year, with the legal exclusion
-- (fewer than 30 sales and no more than the euro limit) left to the reporting script.
create function public.platform_report(p_year integer) returns table (
  seller_id uuid, legal_name text, date_of_birth date, address text, tax_id_type text, tax_id text,
  sales integer, pence bigint,
  q1_sales integer, q1_pence bigint, q2_sales integer, q2_pence bigint,
  q3_sales integer, q3_pence bigint, q4_sales integer, q4_pence bigint)
language sql stable security definer set search_path = '' as $$
  with paid as (
    select o.seller_id, o.item_pence + o.delivery_pence as pence,
      extract(quarter from o.completed_at at time zone 'Europe/London')::integer as q
    from public.orders o
    where o.status = 'completed' and o.funds = 'released'
      and extract(year from o.completed_at at time zone 'Europe/London') = p_year)
  select p.seller_id, t.legal_name, t.date_of_birth, t.address, t.tax_id_type, t.tax_id,
    count(*)::integer, sum(p.pence)::bigint,
    count(*) filter (where q = 1)::integer, coalesce(sum(p.pence) filter (where q = 1), 0)::bigint,
    count(*) filter (where q = 2)::integer, coalesce(sum(p.pence) filter (where q = 2), 0)::bigint,
    count(*) filter (where q = 3)::integer, coalesce(sum(p.pence) filter (where q = 3), 0)::bigint,
    count(*) filter (where q = 4)::integer, coalesce(sum(p.pence) filter (where q = 4), 0)::bigint
  from paid p
  left join public.seller_tax_details t on t.seller_id = p.seller_id
  group by p.seller_id, t.legal_name, t.date_of_birth, t.address, t.tax_id_type, t.tax_id;
$$;
revoke all on function public.platform_report(integer) from public, anon, authenticated;
grant execute on function public.platform_report(integer) to service_role;

-- 5. Buyer protection service start request ---------------------------------------------------
alter table public.orders add column protection_requested_at timestamptz;

commit;
