-- A card dispute gets an ending (plan task 31, rule PAY-09).
--
-- Until now only the start of a card dispute (a chargeback) was handled: the order was frozen and any
-- payout stopped or taken back. Nothing recorded the bank's decision, so the order stayed frozen for
-- ever, and nothing stopped support paying the seller or refunding the buyer while the bank still held
-- the money.
--
-- Now the order records where its dispute stands: open, won (the bank returned the money to Relofted)
-- or lost (the bank gave it to the buyer).
--   * While it is open, the order cannot become due for payout or refund.
--   * Lost: the order closes. Relofted pays nothing more; any payout already made is taken back first.
--   * Won: support decides, as for any problem: pay the seller, or refund the buyer.
--
-- Stored data stays readable by the previous release: one new column that it does not read, and no new
-- value in an existing column. A lost dispute ends as "cancelled, refunded", which is what the buyer
-- sees from their bank.
-- Run once, after 20261225140000_payout_claim.sql.

alter table public.orders add column dispute_outcome text
  check (dispute_outcome in ('open', 'won', 'lost'));
create index orders_open_disputes on public.orders (updated_at) where dispute_outcome = 'open';

-- 1. A dispute is open from the moment it is recorded. A second dispute on a payment that won its first
--    opens it again; a lost one stays lost.
create function private.open_card_dispute() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.orders set dispute_outcome = 'open'
    where id = new.order_id and (dispute_outcome is null or dispute_outcome = 'won');
  return new;
end;
$$;
revoke all on function private.open_card_dispute() from public, anon, authenticated;
create trigger order_events_open_dispute after insert on public.order_events
  for each row when (new.action = 'chargeback') execute function private.open_card_dispute();

-- 2. While the bank is deciding, the order cannot become due for payout or refund, by any route.
create function private.guard_card_dispute() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.dispute_outcome = 'open' and new.dispute_outcome = 'open'
      and new.funds is distinct from old.funds and new.funds in ('release_due', 'refund_due') then
    raise exception 'The buyer''s bank has not decided this card dispute yet. Nothing can be paid or refunded until it does.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_card_dispute() from public, anon, authenticated;
create trigger orders_card_dispute before update of funds on public.orders
  for each row execute function private.guard_card_dispute();

-- 3. The bank's decision, and support's decision after a win. Called by the server only.
create function public.order_dispute(p_action text, p_order uuid, p_ref text default null, p_event text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if ord.dispute_outcome is null then
    raise exception 'This order has no card dispute' using errcode = '23514';
  end if;
  -- A message from the payment provider is acted on once, however often it is sent.
  if p_event is not null then
    insert into public.payment_events (event_id, order_id, action) values (p_event, ord.id, 'dispute_' || p_action)
      on conflict do nothing;
    if not found then return to_jsonb(ord); end if;
  end if;

  if p_action = 'won' then
    if ord.dispute_outcome <> 'open' then return to_jsonb(ord); end if;
    update public.orders set dispute_outcome = 'won' where id = ord.id returning * into ord;
    perform private.log_order(ord, null, 'dispute_won', p_ref);
  elsif p_action = 'lost' then
    if ord.dispute_outcome = 'lost' then return to_jsonb(ord); end if;
    if ord.funds in ('held', 'release_due', 'reversed', 'refund_due') then
      -- Relofted holds the buyer's payment no longer: close the order without moving any money.
      update public.orders set dispute_outcome = 'lost', status = 'cancelled', funds = 'refunded',
          refund_ref = coalesce(refund_ref, p_ref, 'card dispute'), release_at = null
        where id = ord.id returning * into ord;
    elsif ord.funds = 'released' then
      -- The seller still has the payout: take it back, then close (see order_clawback below).
      update public.orders set dispute_outcome = 'lost', status = 'disputed', funds = 'reversal_due',
          refund_after_reversal = false
        where id = ord.id returning * into ord;
    else
      update public.orders set dispute_outcome = 'lost', refund_after_reversal = false
        where id = ord.id returning * into ord;
    end if;
    perform private.log_order(ord, null, 'dispute_lost', p_ref);
    insert into public.email_outbox (user_id, template, data) values (ord.seller_id, 'dispute_lost',
      jsonb_build_object('order_id', ord.id, 'title', ord.title, 'total_pence', ord.total_pence));
  elsif p_action in ('release', 'refund') then
    -- Support's decision when the bank found for Relofted after the seller's payout had been taken back.
    -- (If the seller had not been paid, the usual support decisions apply.)
    if ord.dispute_outcome = 'open' then
      raise exception 'The buyer''s bank has not decided this card dispute yet. Nothing can be paid or refunded until it does.'
        using errcode = '23514';
    end if;
    if ord.dispute_outcome <> 'won' or ord.funds <> 'reversed' then
      raise exception 'This order is not waiting for a decision after a card dispute.' using errcode = '23514';
    end if;
    if p_action = 'release' then
      update public.orders set status = 'completed', funds = 'release_due', completed_at = coalesce(completed_at, now())
        where id = ord.id returning * into ord;
      perform private.log_order(ord, null, 'resolve_release', p_ref);
    else
      update public.listings set status = 'archived' where id = ord.listing_id;
      update public.orders set status = 'cancelled', funds = 'refund_due' where id = ord.id returning * into ord;
      perform private.log_order(ord, null, 'resolve_refund', p_ref);
    end if;
  else
    raise exception 'Invalid dispute action' using errcode = '22023';
  end if;
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_dispute(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.order_dispute(text, uuid, text, text) to service_role;

-- 4. Taking a payout back, as before, with the dispute taken into account when the money is back:
--    lost closes the order; open waits for the bank even if support had asked for a refund.
create or replace function public.order_clawback(p_action text, p_order uuid, p_ref text default null, p_refund boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ord public.orders;
  refund_next boolean;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if p_action = 'start' then
    if ord.funds = 'release_due' then
      -- Not paid out yet: simply stop the payout and hold the money for support.
      update public.orders set funds = 'held', status = 'disputed', release_at = null,
          issue = coalesce(issue, 'Payout stopped for review')
        where id = ord.id returning * into ord;
      insert into public.order_events (order_id, action, status, funds, note) values (ord.id, 'payout_stopped', ord.status, ord.funds, p_ref);
    elsif ord.funds = 'released' then
      update public.orders set funds = 'reversal_due', status = 'disputed', refund_after_reversal = p_refund,
          issue = coalesce(issue, 'Payout being taken back for review')
        where id = ord.id returning * into ord;
      insert into public.order_events (order_id, action, status, funds, note) values (ord.id, 'clawback_started', ord.status, ord.funds, p_ref);
    end if;
  elsif p_action = 'reversed' then
    if ord.funds in ('reversed', 'refund_due', 'refunded') and ord.reversal_ref is not null then return to_jsonb(ord); end if;
    if ord.funds <> 'reversal_due' then raise exception 'No payout is being taken back' using errcode = '23514'; end if;
    refund_next := ord.refund_after_reversal and ord.dispute_outcome is distinct from 'open'
      and ord.dispute_outcome is distinct from 'lost';
    update public.orders set reversal_ref = p_ref,
        funds = case when ord.dispute_outcome = 'lost' then 'refunded' when refund_next then 'refund_due' else 'reversed' end,
        status = case when ord.dispute_outcome = 'lost' or refund_next then 'cancelled' else status end,
        refund_ref = case when ord.dispute_outcome = 'lost' then coalesce(refund_ref, 'card dispute') else refund_ref end
      where id = ord.id returning * into ord;
    insert into public.order_events (order_id, action, status, funds, note) values (ord.id, 'payout_reversed', ord.status, ord.funds, p_ref);
  else
    raise exception 'Invalid clawback action' using errcode = '22023';
  end if;
  return to_jsonb(ord);
end;
$$;
