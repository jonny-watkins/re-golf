-- A buyer accepts only the partial refund offer they were shown (rule FEE-06).
--
-- Before this, accepting took whatever offer was stored at that moment. A seller could offer £50,
-- then change it to 1p just before the buyer pressed Accept, and the buyer would get 1p with no way back.
-- The buyer's browser now sends the amount it showed, and a different stored amount is refused.
-- A request without an amount is still accepted, so the previous release of the site keeps working.
--
-- The function is the one from 20261126100000_partial_refunds_and_return_labels.sql with that one check added.
begin;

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
    -- The buyer's browser sends the offer it showed. A seller who changes the offer just before the
    -- buyer accepts must not have the new amount accepted unseen.
    if p_action = 'accept_partial' and note ~ '^[0-9]{1,7}$' and note::integer <> ord.partial_offer_pence then
      raise exception 'The seller has changed the offer. Check the new amount before you accept.' using errcode = '23514';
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

commit;
