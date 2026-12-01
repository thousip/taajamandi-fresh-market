-- Rollback for 20261202100000_auto_confirm_bargain_orders.sql. Refuses while bulk orders exist (they would lose
-- their link) or a booking limit is set. Never deletes orders, payments or audit rows. The changed functions are restored
-- to their 20261201100000_instant_advance_checkout.sql versions (copied below).
do $$ begin
  if exists (select 1 from public.orders where bargain_request_id is not null) then raise exception 'Rollback refused: bulk (bargain) orders exist'; end if;
  if exists (select 1 from public.product_variants where advance_booking_limit is not null) then raise exception 'Rollback refused: Advance booking limits are set; clear them first'; end if;
end $$;
drop trigger if exists orders_paid_auto_confirm on public.orders;
drop trigger if exists order_items_allocated_auto_confirm on public.order_items;
drop trigger if exists bargain_requests_payment_window on public.bargain_requests;
drop trigger if exists bargain_requests_notify on public.bargain_requests;
drop trigger if exists orders_notify on public.orders;
drop function if exists private.order_paid_auto_confirm();
drop function if exists private.order_item_allocated_auto_confirm();
drop function if exists private.bargain_payment_window();
drop function if exists private.notify_bargain_change();
drop function if exists private.notify_order_change();
drop function if exists public.create_bargain_order(uuid, uuid, uuid, uuid, text, date, uuid);
drop function if exists public.expire_bargain_offers();

-- restored from 20261201100000_instant_advance_checkout.sql
create or replace function private.order_item_reserves_stock()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_p record; v_avail numeric; v_type text;
begin
  if new.variant_id is null then return new; end if;
  select p.name, pv.track_stock, pv.name size into v_p
  from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = new.variant_id;
  if not v_p.track_stock then return new; end if;
  update public.inventory set quantity_reserved = quantity_reserved + new.quantity, updated_at = now()
  where variant_id = new.variant_id and quantity_on_hand - quantity_reserved >= new.quantity;
  if found then
    insert into public.inventory_reservations (order_id, variant_id, quantity) values (new.order_id, new.variant_id, new.quantity)
    on conflict (order_id, variant_id) do update set quantity = public.inventory_reservations.quantity + excluded.quantity;
    insert into public.inventory_transactions (variant_id, transaction_type, quantity_delta, reference_type, reference_id, notes)
    values (new.variant_id, 'reservation', new.quantity, 'order', new.order_id, 'Reserved at checkout');
    new.fulfilment_status := 'reserved';
    return new;
  end if;
  v_type := private.pending_delivery_type(new.order_id);
  if v_type = 'advance' then
    new.fulfilment_status := 'awaiting_procurement';
    return new;
  end if;
  select greatest(0, coalesce(max(quantity_on_hand - quantity_reserved), 0)) into v_avail from public.inventory where variant_id = new.variant_id;
  if v_avail <= 0 then
    raise exception '% (%) is out of stock. Remove it from your basket to continue.', v_p.name, v_p.size using errcode = '22023';
  end if;
  raise exception 'Only % left of % (%). Reduce the quantity to continue.', trim(to_char(v_avail, 'FM999999990.###')), v_p.name, v_p.size using errcode = '22023';
end $$;

create or replace function public.create_order_from_cart(p_user_id uuid, p_address_id uuid, p_delivery_zone_id uuid, p_delivery_slot_id uuid, p_payment_method text, p_customer_note text, p_requested_delivery_date date, p_delivery_type text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_result jsonb;
  v_order_id uuid;
  v_slot public.delivery_slots%rowtype;
  v_taken integer;
  v_now_ist timestamp := now() at time zone 'Asia/Kolkata';
begin
  if p_requested_delivery_date is null or p_delivery_type not in ('same_day','advance') then
    raise exception 'A valid delivery type and date are required' using errcode = '22023';
  end if;

  if exists (select 1 from public.cart_items ci join public.carts c on c.id = ci.cart_id
             where c.user_id = p_user_id and ci.quantity > 50) then
    raise exception 'A basket item is above the limit of 50; reduce the quantity or send a bargain request for bulk orders'
      using errcode = '22023';
  end if;

  if p_delivery_slot_id is not null then
    select * into v_slot from public.delivery_slots
    where id = p_delivery_slot_id and is_active = true
      and (zone_id is null or zone_id = p_delivery_zone_id)
    for update;
    if not found then
      raise exception 'Selected delivery slot is unavailable' using errcode = '22023';
    end if;
    if p_requested_delivery_date = v_now_ist::date and v_slot.ends_at <= v_now_ist::time then
      raise exception 'This delivery slot has already ended today; choose a later slot or date' using errcode = '22023';
    end if;
    select count(*) into v_taken from public.orders
    where delivery_slot_id = p_delivery_slot_id
      and delivery_date = p_requested_delivery_date
      and status not in ('cancelled','refunded');
    if v_taken >= v_slot.max_orders then
      raise exception 'Selected delivery slot is full for that date; choose another slot or date' using errcode = '22023';
    end if;
  end if;

  perform set_config('taaja.delivery_type', p_delivery_type, true); -- 1 Dec 2026: read by the stock trigger
  v_result := public.create_order_from_cart(p_user_id, p_address_id, p_delivery_zone_id,
                                            p_delivery_slot_id, p_payment_method, p_customer_note);
  v_order_id := (v_result->>'order_id')::uuid;

  update public.orders
    set delivery_date = p_requested_delivery_date, delivery_type = p_delivery_type
  where id = v_order_id;

  return v_result || jsonb_build_object('delivery_date', p_requested_delivery_date, 'delivery_type', p_delivery_type);
end;
$function$;

create or replace function public.expire_unpaid_online_order(p_order_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_order public.orders%rowtype; v_cart uuid; v_item record; v_restored integer := 0; v_mode text;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if v_order.payment_method <> 'razorpay' or v_order.status <> 'pending' or v_order.payment_status not in ('pending', 'failed') then
    return jsonb_build_object('order_id', p_order_id, 'expired', false, 'reason', 'not an unpaid online order');
  end if;
  update public.orders set status = 'cancelled', cancellation_reason = left(coalesce(nullif(btrim(p_reason), ''), 'Online payment not completed'), 500),
    cancelled_at = now(), updated_at = now() where id = p_order_id;
  update public.payments set status = 'failed', updated_at = now() where order_id = p_order_id and provider = 'razorpay' and status in ('created', 'failed');
  insert into public.carts (user_id) values (v_order.user_id) on conflict (user_id) do nothing;
  select id into v_cart from public.carts where user_id = v_order.user_id;
  v_mode := case when v_order.checkout_group_id is null then null when v_order.delivery_type = 'same_day' then 'instant' else 'advance' end;
  for v_item in select variant_id, sum(quantity)::integer q from public.order_items
                where order_id = p_order_id and variant_id is not null and promo_type is null group by variant_id loop
    begin
      insert into public.cart_items (cart_id, variant_id, quantity, delivery_mode) values (v_cart, v_item.variant_id, least(v_item.q, 50), v_mode)
      on conflict (cart_id, variant_id, coalesce(delivery_mode, '')) do update set quantity = least(public.cart_items.quantity + excluded.quantity, 50), updated_at = now()
      where public.cart_items.quantity <= 50;
    exception when sqlstate '22023' then
      -- the mode is no longer allowed (switched off, or Instant stock gone): return the item without a mode so the
      -- customer chooses again; nothing they picked is lost
      insert into public.cart_items (cart_id, variant_id, quantity, delivery_mode) values (v_cart, v_item.variant_id, least(v_item.q, 50), null)
      on conflict (cart_id, variant_id, coalesce(delivery_mode, '')) do update set quantity = least(public.cart_items.quantity + excluded.quantity, 50), updated_at = now()
      where public.cart_items.quantity <= 50;
    end;
    v_restored := v_restored + 1;
  end loop;
  if v_order.checkout_group_id is not null and not exists (select 1 from public.orders where checkout_group_id = v_order.checkout_group_id and status <> 'cancelled') then
    update public.checkout_groups set payment_status = case when payment_status = 'pending' then 'cancelled' else payment_status end, updated_at = now()
    where id = v_order.checkout_group_id and payment_status in ('pending', 'failed');
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'order_payment_expired', 'order', p_order_id, jsonb_build_object('reason', p_reason, 'basket_lines_restored', v_restored));
  return jsonb_build_object('order_id', p_order_id, 'expired', true, 'basket_lines_restored', v_restored);
end;
$function$;

drop function if exists private.try_auto_confirm(uuid);
drop table if exists public.notification_outbox;
alter table public.orders drop constraint if exists orders_bargain_prepaid_only;
drop index if exists public.orders_one_open_per_bargain;
alter table public.bargain_requests drop column if exists order_id;
alter table public.orders drop column if exists bargain_request_id;
alter table public.bargain_requests drop column if exists payment_due_at;
alter table public.product_variants drop column if exists advance_booking_limit;
delete from public.store_settings where key = 'auto_confirm_orders';
