-- An order is claimed before its seller is paid (rule PAY-08).
--
-- The server reads the orders that are due for payout, then pays each one through the payment
-- provider, then records the payout. If support refunded one of those orders, or the buyer's bank
-- disputed it, in the seconds between the reading and the paying, the seller was paid and the buyer
-- was refunded as well.
--
-- Now the server claims an order just before paying it. While an order is claimed, nothing can move
-- it out of "payout due" except recording the payout. A refund or a freeze is refused for those few
-- seconds; once the payout is recorded it goes the proper way, by taking the payout back first.
--
-- A claim is given up if the payment provider certainly did not pay. A claim left by a run that died
-- can be taken over after ten minutes: the provider is asked again with the same reference, so the
-- seller cannot be paid twice.
--
-- Claims live in their own table, so claiming does not change the order's "last changed" time, which
-- the money check uses to spot a payout that is stuck. Nothing here changes stored orders, and the
-- previous release of the site, which never claims, works as before.
begin;

create table private.order_release_claims (
  order_id uuid primary key references public.orders(id) on delete cascade,
  claimed_at timestamptz not null default now()
);
alter table private.order_release_claims enable row level security;
revoke all on private.order_release_claims from public, anon, authenticated;

-- True if this run now holds the claim and may pay the seller.
create function public.order_claim_release(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  ord public.orders;
  held uuid;
begin
  -- The same lock every order function takes, so a refund and a claim cannot pass each other.
  select * into ord from public.orders where id = p_order for update;
  if not found or ord.funds <> 'release_due' then return false; end if;
  insert into private.order_release_claims as c (order_id) values (p_order)
    on conflict (order_id) do update set claimed_at = now()
      where c.claimed_at < now() - interval '10 minutes'
    returning order_id into held;
  return held is not null;
end;
$$;
revoke all on function public.order_claim_release(uuid) from public, anon, authenticated;
grant execute on function public.order_claim_release(uuid) to service_role;

-- Gives a claim up. Only for a payout the payment provider certainly did not make.
create function public.order_unclaim_release(p_order uuid) returns void
language sql security definer set search_path = '' as $$
  delete from private.order_release_claims where order_id = p_order;
$$;
revoke all on function public.order_unclaim_release(uuid) from public, anon, authenticated;
grant execute on function public.order_unclaim_release(uuid) to service_role;

create function private.guard_release_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.funds = 'release_due' and new.funds <> 'release_due' then
    if new.funds = 'released' then
      delete from private.order_release_claims where order_id = old.id;
    elsif exists (select 1 from private.order_release_claims where order_id = old.id) then
      raise exception 'This order is being paid to the seller. Try again in a few minutes.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_release_claim() from public, anon, authenticated;
create trigger orders_release_claim before update of funds on public.orders
  for each row execute function private.guard_release_claim();

commit;
