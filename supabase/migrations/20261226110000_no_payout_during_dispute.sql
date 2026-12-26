-- A seller is not paid while a card dispute on the order is open (rules PAY-08 and PAY-09).
--
-- Found by a review of the two migrations before this one. When the bank opens a dispute on an order
-- that is due for payout, the server records the dispute and then stops the payout, as two steps. If the
-- second step failed (the database was briefly unreachable, or the order was being paid at that moment
-- and the payment provider then refused the payout), the order stayed due for payout with its dispute
-- open, and the next payout run would have paid the seller.
--
-- Now an order whose dispute is open cannot be claimed for payout. The payment provider sends its
-- message again, which stops the payout properly; and the bank's decision ends it either way.
-- Run once, after 20261226100000_card_dispute_ending.sql.
begin;
create or replace function public.order_claim_release(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  ord public.orders;
  held uuid;
begin
  -- The same lock every order function takes, so a refund and a claim cannot pass each other.
  select * into ord from public.orders where id = p_order for update;
  if not found or ord.funds <> 'release_due' or ord.dispute_outcome = 'open' then return false; end if;
  insert into private.order_release_claims as c (order_id) values (p_order)
    on conflict (order_id) do update set claimed_at = now()
      where c.claimed_at < now() - interval '10 minutes'
    returning order_id into held;
  return held is not null;
end;
$$;

-- An order frozen by a card dispute before the last migration has no dispute recorded on it, so nothing
-- could end it. Mark those open: the next payout run asks the payment provider how each one stands.
-- (There are none on a new database.)
update public.orders o set dispute_outcome = 'open'
  where o.dispute_outcome is null and o.status = 'disputed'
    and exists (select 1 from public.order_events e where e.order_id = o.id and e.action = 'chargeback');
commit;
