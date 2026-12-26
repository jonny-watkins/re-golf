-- The buyer chooses a postage service and pays its price (plan task 9; Decision "Who pays postage").
--
-- Until now every order carried the fixed delivery charge from the settings. Now, where postage labels
-- are switched on, the server works out what each service costs for the parcel, the buyer chooses one,
-- and the server records that service and its price on the order here, straight after the buyer
-- reserves the item and before the payment page is made. The total follows by itself (it is item plus
-- fee plus delivery), and payment is still only accepted if it matches that total.
--
-- Only the server's own key can do this: a member cannot set their own postage price. An order
-- reserved without a choice keeps the fixed charge, as before.
--
-- Going back a release: the two new columns are optional and the previous release ignores them.
-- Run once, after 20261226140000_listing_confirmations.sql.
begin;

alter table public.orders add column postage_code text check (char_length(postage_code) between 1 and 200);
alter table public.orders add column postage_name text check (char_length(postage_name) between 1 and 200);

create function public.order_set_postage(p_order uuid, p_code text, p_name text, p_pence integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if coalesce(btrim(p_code), '') = '' or coalesce(btrim(p_name), '') = '' then
    raise exception 'A postage service is required' using errcode = '22023';
  end if;
  if p_pence is null or p_pence < 1 or p_pence > 100000 then
    raise exception 'The postage price is not valid' using errcode = '22023';
  end if;
  -- Asked again with the same choice (a retried request): nothing to do.
  if ord.postage_code = p_code and ord.delivery_pence = p_pence then return to_jsonb(ord); end if;
  -- Only before the payment page exists: after that the buyer has been shown a total.
  if ord.status <> 'awaiting_payment' or ord.expires_at <= now() or ord.checkout_ref is not null
      or ord.postage_code is not null then
    raise exception 'Postage can only be chosen when the order is first made' using errcode = '23514';
  end if;
  update public.orders set postage_code = p_code, postage_name = p_name, delivery_pence = p_pence
    where id = ord.id returning * into ord;
  perform private.log_order(ord, null, 'postage_chosen', p_name);
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_set_postage(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.order_set_postage(uuid, text, text, integer) to service_role;

commit;
