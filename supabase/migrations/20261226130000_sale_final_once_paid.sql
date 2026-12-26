-- Once the seller has been paid, the sale is final (rule PAY-10; the owner's answer to Q12).
--
-- The buyer has 48 hours from delivery to report a problem. After that the item counts as accepted and
-- the seller is paid. Until now support could still choose "refund" on such an order: the payout was
-- taken back from the seller first, and if the seller's balance was empty that never worked, so the
-- buyer waited for ever.
--
-- Now the database refuses to take a payout back for a support refund. It still takes one back when
-- the buyer's bank disputes the charge (rule PAY-07), which is not Relofted's choice, and support can
-- still stop a payout that has not left yet. An order already on its way to a refund is not touched.
-- The function is otherwise as it was in 20261226100000_card_dispute_ending.sql.
-- Run once, after 20261226120000_email_claim.sql.
begin;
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
      -- Support asking for a refund (p_refund) is refused: the sale is final. A card dispute is not.
      if p_refund then
        raise exception 'The seller has been paid for this order, so the sale is final and it cannot be refunded.'
          using errcode = '23514';
      end if;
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
commit;
