-- Plan task 11, rule ORD-19: where Relofted bought the postage label, the carrier's own tracking
-- moves the order on. This records the carrier's first scan of the parcel as "posted", for a seller
-- who handed the parcel over but did not press "I have posted it"; without it such an order would be
-- refunded as never posted. The delivered scan uses order_system('mark_delivered'), which exists.
--
-- Going back a release is safe: nothing stored changes shape, and the previous release never calls this.
begin;

create function public.order_label_posted(p_order uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  -- Posted already, or moved on some other way: nothing to do.
  if ord.status <> 'paid' then return to_jsonb(ord); end if;
  if ord.label_parcel is null or ord.label_cancelled_at is not null then
    raise exception 'This order has no postage label to follow' using errcode = '23514';
  end if;
  update public.orders set status = 'dispatched', dispatched_at = now(), tracking = ord.label_tracking
    where id = ord.id returning * into ord;
  -- Logged as the seller's own "dispatch" is, so the buyer gets the same email. No person did it.
  perform private.log_order(ord, null, 'dispatch', 'carrier scan');
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_label_posted(uuid) from public, anon, authenticated;
grant execute on function public.order_label_posted(uuid) to service_role;

commit;
