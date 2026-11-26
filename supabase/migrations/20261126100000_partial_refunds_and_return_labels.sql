-- Two more ways to settle a reported problem:
--   1. Partial refund: the seller offers part of the item price back and the buyer keeps the
--      item. If the buyer accepts, they get that amount plus the same share of the buyer
--      protection fee, and the seller is paid the rest. If they decline, the problem stays open.
--   2. Seller-paid return: when asking for the item back, the seller may upload a prepaid return
--      label, so the buyer does not pay the return postage. Otherwise the buyer pays, as before.
-- As before, nothing here moves money: the server worker carries out what the database decides.
begin;

alter table public.orders
  add column partial_offer_pence integer check (partial_offer_pence > 0),
  add column partial_item_pence integer check (partial_item_pence > 0),
  add column partial_refund_pence integer check (partial_refund_pence > 0),
  add column partial_refund_ref text,
  add column return_label_at timestamptz;

-- The prepaid label (it shows the seller's address). Only the server reads or writes it, and it is
-- deleted as soon as the problem is settled.
create table public.order_return_labels (
  order_id uuid primary key references public.orders(id) on delete cascade,
  content_type text not null check (content_type in ('application/pdf', 'image/png', 'image/jpeg')),
  bytes bytea not null check (octet_length(bytes) between 1 and 2097152),
  created_at timestamptz not null default now()
);
alter table public.order_return_labels enable row level security;
revoke all on public.order_return_labels from public, anon, authenticated;

-- Details only needed while the problem is open: the return address, a pending offer, the label.
create or replace function private.clear_return_address() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'disputed' then
    new.return_address := null;
    new.partial_offer_pence := null;
    delete from public.order_return_labels where order_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.clear_return_address() from public, anon, authenticated;

-- The seller's share after an accepted partial refund: item price plus delivery, less the amount
-- given back from the item price. The buyer protection fee share is Relofted's to give back.
create function private.seller_share(o public.orders) returns integer
language sql immutable set search_path = '' as $$
  select o.item_pence + o.delivery_pence - coalesce(o.partial_item_pence, 0);
$$;
revoke all on function private.seller_share(public.orders) from public, anon, authenticated;

create or replace function public.order_return(p_action text, p_order uuid, p_text text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  s private.marketplace_settings;
  ord public.orders;
  note text := nullif(btrim(coalesce(p_text, '')), '');
  offer integer;
begin
  if actor is null or not exists (select 1 from auth.users where id = actor and email_confirmed_at is not null) then
    raise exception 'Confirm your email before buying or selling' using errcode = '42501';
  end if;
  select * into s from private.marketplace_settings where singleton;
  select * into ord from public.orders where id = p_order and actor in (buyer_id, seller_id) for update;
  if not found then raise exception 'Order unavailable' using errcode = 'P0002'; end if;
  if ord.status <> 'disputed' or ord.funds <> 'held' then
    raise exception 'This order has no open problem to settle' using errcode = '23514';
  end if;
  if private.order_with_bank(ord.id) then
    raise exception 'Relofted support is handling this order' using errcode = '42501';
  end if;

  if p_action = 'withdraw' then
    -- The buyer is satisfied after all: the sale completes and the seller is paid.
    if actor <> ord.buyer_id then raise exception 'Buyer action only' using errcode = '42501'; end if;
    if ord.return_posted_at is not null then
      raise exception 'You have already posted the item back' using errcode = '23514';
    end if;
    update public.orders set status = 'completed', funds = 'release_due', completed_at = now()
      where id = ord.id returning * into ord;
  elsif p_action = 'refund' then
    -- The seller refunds in full: either without wanting the item back, or because it has come back.
    if actor <> ord.seller_id then raise exception 'Seller action only' using errcode = '42501'; end if;
    update public.listings set status = 'archived' where id = ord.listing_id;
    update public.orders set status = 'cancelled', funds = 'refund_due' where id = ord.id returning * into ord;
  elsif p_action = 'offer_partial' then
    -- The seller offers part of the item price back; the buyer keeps the item if they accept.
    if actor <> ord.seller_id then raise exception 'Seller action only' using errcode = '42501'; end if;
    if ord.return_escalated_at is not null then
      raise exception 'Relofted support is deciding this order' using errcode = '23514';
    end if;
    if ord.return_by is not null then
      raise exception 'You have asked for the item back, so a partial refund is no longer possible' using errcode = '23514';
    end if;
    offer := case when note ~ '^[0-9]{1,7}$' then note::integer end;
    if offer is null or offer < 1 or offer >= ord.item_pence then
      raise exception 'Offer an amount above £0 and below the item price. To give everything back, refund in full.'
        using errcode = '22023';
    end if;
    update public.orders set partial_offer_pence = offer where id = ord.id returning * into ord;
  elsif p_action in ('accept_partial', 'decline_partial') then
    if actor <> ord.buyer_id then raise exception 'Buyer action only' using errcode = '42501'; end if;
    if ord.partial_offer_pence is null then
      raise exception 'There is no partial refund offer to answer' using errcode = '23514';
    end if;
    note := ord.partial_offer_pence::text;
    if p_action = 'decline_partial' then
      update public.orders set partial_offer_pence = null where id = ord.id returning * into ord;
    else
      -- The buyer keeps the item. They get the offer plus the same share of the protection fee;
      -- the seller is paid the rest of the item price and the delivery charge.
      update public.orders set
          partial_item_pence = ord.partial_offer_pence,
          partial_refund_pence = ord.partial_offer_pence
            + round(ord.fee_pence::numeric * ord.partial_offer_pence / ord.item_pence)::integer,
          partial_offer_pence = null,
          status = 'completed', funds = 'release_due', completed_at = now()
        where id = ord.id returning * into ord;
    end if;
  elsif p_action = 'request_return' then
    if actor <> ord.seller_id then raise exception 'Seller action only' using errcode = '42501'; end if;
    if ord.return_by is not null then return to_jsonb(ord); end if;
    if ord.return_escalated_at is not null then
      raise exception 'Relofted support is deciding this order' using errcode = '23514';
    end if;
    if note is null or char_length(note) < 10 then
      raise exception 'Enter the address the item should be sent back to' using errcode = '22023';
    end if;
    -- Asking for the item back replaces any partial refund offer.
    update public.orders set return_address = left(note, 300), return_by = now() + make_interval(days => s.return_days),
        partial_offer_pence = null
      where id = ord.id returning * into ord;
    note := null;  -- the address is not copied into the order history
  elsif p_action = 'return_posted' then
    if actor <> ord.buyer_id then raise exception 'Buyer action only' using errcode = '42501'; end if;
    if ord.return_posted_at is not null then return to_jsonb(ord); end if;
    if ord.return_by is null then
      raise exception 'The seller has not asked for the item back' using errcode = '23514';
    end if;
    if note is null or char_length(note) < 6 then
      raise exception 'Enter the carrier and tracking number' using errcode = '22023';
    end if;
    update public.orders set return_tracking = left(note, 100), return_posted_at = now()
      where id = ord.id returning * into ord;
  elsif p_action = 'escalate' then
    -- Either side asks support to decide. This stops the automatic return deadlines.
    if ord.return_escalated_at is not null then return to_jsonb(ord); end if;
    if note is null then raise exception 'Say what you need Relofted to decide' using errcode = '22023'; end if;
    update public.orders set return_escalated_at = now(), partial_offer_pence = null
      where id = ord.id returning * into ord;
  else
    raise exception 'Invalid order action' using errcode = '22023';
  end if;
  perform private.log_order(ord, actor,
    case p_action when 'withdraw' then 'withdraw_issue' when 'refund' then 'seller_refund' else p_action end,
    left(note, 2000));
  return to_jsonb(ord);
end;
$$;

-- The seller uploads a prepaid return label after asking for the item back. Called by the server
-- (which checks the file) with the signed-in member's ID.
create function public.attach_return_label(p_order uuid, p_user uuid, p_type text, p_bytes bytea)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ord public.orders;
  first_label boolean;
begin
  select * into ord from public.orders where id = p_order and seller_id = p_user for update;
  if not found then raise exception 'Order unavailable' using errcode = 'P0002'; end if;
  if ord.status <> 'disputed' or ord.funds <> 'held' or ord.return_by is null then
    raise exception 'Ask for the item back first, then add the return label' using errcode = '23514';
  end if;
  if ord.return_posted_at is not null then
    raise exception 'The buyer has already posted the item back' using errcode = '23514';
  end if;
  if ord.return_escalated_at is not null or private.order_with_bank(ord.id) then
    raise exception 'Relofted support is deciding this order' using errcode = '23514';
  end if;
  first_label := ord.return_label_at is null;
  insert into public.order_return_labels (order_id, content_type, bytes) values (ord.id, p_type, p_bytes)
    on conflict (order_id) do update set content_type = excluded.content_type, bytes = excluded.bytes, created_at = now();
  update public.orders set return_label_at = now() where id = ord.id returning * into ord;
  -- The buyer is emailed about the first label only; a corrected label just replaces it.
  if first_label then perform private.log_order(ord, p_user, 'return_label', null); end if;
  return to_jsonb(ord);
end;
$$;
revoke all on function public.attach_return_label(uuid, uuid, text, bytea) from public, anon, authenticated;
grant execute on function public.attach_return_label(uuid, uuid, text, bytea) to service_role;

-- The worker records the partial refund it has made, before paying the seller the rest.
create function public.order_partial_refunded(p_order uuid, p_ref text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found or ord.partial_refund_pence is null then
    raise exception 'No partial refund is due' using errcode = '23514';
  end if;
  if ord.partial_refund_ref is not null then return to_jsonb(ord); end if;
  update public.orders set partial_refund_ref = p_ref where id = ord.id returning * into ord;
  perform private.log_order(ord, null, 'partial_refunded', null);
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_partial_refunded(uuid, text) from public, anon, authenticated;
grant execute on function public.order_partial_refunded(uuid, text) to service_role;

-- Emails, now including partial refunds and prepaid labels. The seller's amount is what they will
-- actually receive, after any partial refund.
create or replace function private.queue_order_email() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  info jsonb;
  to_buyer text;
  to_seller text;
begin
  select * into o from public.orders where id = new.order_id;
  if new.action = 'payment_succeeded' then to_buyer := 'order_paid'; to_seller := 'order_sold';
  elsif new.action = 'dispatch' then to_buyer := 'order_posted';
  elsif new.action = 'confirm_delivery' then to_seller := 'order_delivered';
  elsif new.action in ('assume_delivered', 'mark_delivered') then to_buyer := 'order_check'; to_seller := 'order_delivered';
  elsif new.action in ('accept', 'hold_elapsed', 'resolve_release', 'withdraw_issue') then to_seller := 'order_completed';
  elsif new.action = 'released' then to_seller := 'order_paid_out';
  elsif new.action = 'report_issue' then to_seller := 'order_issue';
  elsif new.action = 'request_return' then to_buyer := 'return_requested';
  elsif new.action = 'return_label' then to_buyer := 'return_label';
  elsif new.action = 'return_posted' then to_seller := 'return_posted';
  elsif new.action = 'return_not_posted' then to_buyer := 'return_expired'; to_seller := 'order_completed';
  elsif new.action = 'offer_partial' then to_buyer := 'partial_offered';
  elsif new.action = 'decline_partial' then to_seller := 'partial_declined';
  elsif new.action = 'accept_partial' then to_buyer := 'partial_accepted_buyer'; to_seller := 'partial_accepted_seller';
  elsif new.action = 'partial_refunded' then to_buyer := 'partial_refunded';
  elsif new.action in ('not_dispatched_refund', 'resolve_refund', 'seller_refund', 'return_assumed') then
    to_buyer := 'order_refunding'; to_seller := 'order_cancelled';
  elsif new.action = 'late_payment_refund' then to_buyer := 'order_refunding';
  elsif new.action = 'refunded' then to_buyer := 'order_refunded';
  else return new;
  end if;
  info := jsonb_build_object('order_id', o.id, 'title', o.title, 'total_pence', o.total_pence,
    'seller_pence', private.seller_share(o), 'tracking', o.tracking,
    'dispatch_by', o.dispatch_by, 'release_at', o.release_at,
    'return_by', o.return_by, 'return_tracking', o.return_tracking,
    'return_label', o.return_label_at is not null,
    'offer_pence', coalesce(o.partial_offer_pence, o.partial_item_pence),
    'partial_refund_pence', o.partial_refund_pence);
  if to_buyer is not null then insert into public.email_outbox (user_id, template, data) values (o.buyer_id, to_buyer, info); end if;
  if to_seller is not null then insert into public.email_outbox (user_id, template, data) values (o.seller_id, to_seller, info); end if;
  return new;
end;
$$;

-- HMRC figures count what the seller actually received.
create or replace function public.seller_year_sales(p_seller uuid, p_year integer default null)
returns table (sales integer, pence bigint)
language sql stable security definer set search_path = '' as $$
  select count(*)::integer, coalesce(sum(private.seller_share(o)), 0)::bigint
  from public.orders o
  where o.seller_id = p_seller
    and o.paid_at is not null
    and o.funds <> 'refunded'
    and o.status not in ('cancelled', 'expired')
    and extract(year from o.paid_at at time zone 'Europe/London')
      = coalesce(p_year, extract(year from now() at time zone 'Europe/London'));
$$;

create or replace function public.platform_report(p_year integer) returns table (
  seller_id uuid, legal_name text, date_of_birth date, address text, tax_id_type text, tax_id text,
  sales integer, pence bigint,
  q1_sales integer, q1_pence bigint, q2_sales integer, q2_pence bigint,
  q3_sales integer, q3_pence bigint, q4_sales integer, q4_pence bigint)
language sql stable security definer set search_path = '' as $$
  with paid as (
    select o.seller_id, private.seller_share(o) as pence,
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

commit;
