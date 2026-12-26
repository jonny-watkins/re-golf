-- Postage labels bought by Relofted (plan task 10; Decision "Who pays postage").
--
-- Where the buyer chose a postage service (20261226150000_postage_choice.sql), Relofted buys the label
-- once the buyer has paid, and the seller prints it. This records the label on the order.
--
-- Money: the seller is paid the item price only when Relofted bought the label, because the postage the
-- buyer paid went to the carrier. A seller who arranged postage themselves (no label on the order) is
-- still paid the postage with the item price, as before. Every amount shown or paid to a seller comes
-- from private.seller_share, so the emails, the payout and the tax figures all follow.
--
-- Going back a release: the new columns are optional and the previous release ignores them. But it
-- would pay the postage to the seller of an order that has a label: do not go back past this release
-- while such an order is waiting to be paid out.
-- Run once, after 20261226150000_postage_choice.sql.
begin;

alter table public.orders add column label_shipment text check (char_length(label_shipment) between 1 and 200);
alter table public.orders add column label_parcel bigint;
alter table public.orders add column label_tracking text check (char_length(label_tracking) between 1 and 100);
alter table public.orders add column label_at timestamptz;
alter table public.orders add column label_cancelled_at timestamptz;

create or replace function private.seller_share(o public.orders) returns integer
language sql immutable set search_path = '' as $$
  select o.item_pence + case when o.label_parcel is null then o.delivery_pence else 0 end
    - coalesce(o.partial_item_pence, 0);
$$;

-- Records the label the server has bought for a paid order. Only the server's own key can call it.
create function public.order_set_label(p_order uuid, p_shipment text, p_parcel bigint, p_tracking text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if coalesce(btrim(p_shipment), '') = '' or p_parcel is null or coalesce(btrim(p_tracking), '') = '' then
    raise exception 'A label needs its shipment, parcel and tracking number' using errcode = '22023';
  end if;
  -- Recorded already (a repeated run): nothing to do.
  if ord.label_parcel is not null then return to_jsonb(ord); end if;
  if ord.status <> 'paid' or ord.postage_code is null then
    raise exception 'A label is only for a paid order whose buyer chose a postage service' using errcode = '23514';
  end if;
  update public.orders set label_shipment = p_shipment, label_parcel = p_parcel,
      label_tracking = left(btrim(p_tracking), 100), label_at = now()
    where id = ord.id returning * into ord;
  perform private.log_order(ord, null, 'label_bought', ord.postage_name);
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_set_label(uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.order_set_label(uuid, text, bigint, text) to service_role;

-- Records that an unused label was cancelled with the carrier, so Relofted is not charged for it.
create function public.order_label_cancelled(p_order uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare ord public.orders;
begin
  select * into ord from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if ord.label_parcel is null or ord.label_cancelled_at is not null then return to_jsonb(ord); end if;
  if ord.dispatched_at is not null then
    raise exception 'This label has been used' using errcode = '23514';
  end if;
  update public.orders set label_cancelled_at = now() where id = ord.id returning * into ord;
  perform private.log_order(ord, null, 'label_cancelled');
  return to_jsonb(ord);
end;
$$;
revoke all on function public.order_label_cancelled(uuid) from public, anon, authenticated;
grant execute on function public.order_label_cancelled(uuid) to service_role;

commit;
