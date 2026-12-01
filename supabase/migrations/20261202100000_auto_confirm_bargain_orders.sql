-- Auto-confirmation, Advance booking limits, prepaid bulk (bargain) orders and a dry-run notification outbox
-- (2 Dec 2026). QA first. Rollback: supabase/rollback/20261202100000_auto_confirm_bargain_orders_rollback.sql
--
-- 1. One server-side decision (private.try_auto_confirm) confirms a pending order only when every check passes:
--    products/sizes still active and available, payment done (COD: the existing COD policy), no line waiting for
--    stock. Called after checkout, after a verified payment (trigger) and after stock is allocated to a booking.
--    Switch: store_settings 'auto_confirm_orders' (missing = on).
-- 2. Advance bookings beyond physical stock are limited per size (product_variants.advance_booking_limit; null = no
--    limit, 0 = no booking without stock). The size row is locked, so two checkouts cannot both pass the limit.
-- 3. An accepted bargain (admin approved the customer's offer, or the customer accepted a counter-offer) is NOT an
--    order. It waits for payment until bargain_requests.payment_due_at. create_bargain_order turns it into ONE
--    prepaid order (Razorpay only; COD is impossible, enforced by a constraint) that is paid through the existing
--    payment-ops / apply_order_payment path, and confirmed only after the server verified the payment.
-- 4. notification_outbox records what would be sent (status 'dry_run'); nothing sends from it.

-- 1. Auto-confirm --------------------------------------------------------------------------------------------------
insert into public.store_settings (key, value, is_public) values ('auto_confirm_orders', '{"value": true}'::jsonb, false)
on conflict (key) do nothing;

create or replace function private.try_auto_confirm(p_order_id uuid)
returns text language plpgsql security definer set search_path to '' as $$
declare o public.orders%rowtype; v_on boolean;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found or o.status <> 'pending' then return 'not_pending'; end if;
  select (value ->> 'value')::boolean into v_on from public.store_settings where key = 'auto_confirm_orders';
  if v_on is false then return 'disabled'; end if;
  if o.payment_method <> 'cod' and o.payment_status <> 'paid' then return 'awaiting_payment'; end if;
  if exists (select 1 from public.order_items where order_id = p_order_id and fulfilment_status = 'awaiting_procurement') then
    return 'awaiting_stock';
  end if;
  if exists (select 1 from public.order_items oi join public.product_variants pv on pv.id = oi.variant_id
             join public.products p on p.id = pv.product_id
             where oi.order_id = p_order_id and (not pv.is_active or not p.is_active or not pv.is_available)) then
    return 'needs_review';
  end if;
  update public.orders set status = 'confirmed', confirmed_at = now(), updated_at = now() where id = p_order_id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'order_auto_confirmed', 'order', p_order_id,
          jsonb_build_object('payment_method', o.payment_method, 'payment_status', o.payment_status, 'delivery_type', o.delivery_type));
  return 'confirmed';
end $$;
revoke all on function private.try_auto_confirm(uuid) from public, anon, authenticated;

-- After a verified payment (any path: single order, checkout group, bulk order) and after stock allocation.
create or replace function private.order_paid_auto_confirm()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then perform private.try_auto_confirm(new.id); end if;
  return null;
end $$;
revoke all on function private.order_paid_auto_confirm() from public, anon, authenticated;
drop trigger if exists orders_paid_auto_confirm on public.orders;
create trigger orders_paid_auto_confirm after update of payment_status on public.orders
  for each row execute function private.order_paid_auto_confirm();

create or replace function private.order_item_allocated_auto_confirm()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.fulfilment_status = 'allocated' and old.fulfilment_status is distinct from 'allocated' then perform private.try_auto_confirm(new.order_id); end if;
  return null;
end $$;
revoke all on function private.order_item_allocated_auto_confirm() from public, anon, authenticated;
drop trigger if exists order_items_allocated_auto_confirm on public.order_items;
create trigger order_items_allocated_auto_confirm after update of fulfilment_status on public.order_items
  for each row execute function private.order_item_allocated_auto_confirm();

-- 2. Advance booking limits ----------------------------------------------------------------------------------------
alter table public.product_variants add column if not exists advance_booking_limit numeric(12,3);
do $$ begin
  alter table public.product_variants add constraint product_variants_advance_booking_limit_check check (advance_booking_limit is null or advance_booking_limit >= 0);
exception when duplicate_object then null; end $$;

-- Stock trigger: as 20261201100000, plus the booking limit for Advance lines that wait for stock.
create or replace function private.order_item_reserves_stock()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_p record; v_avail numeric; v_type text; v_waiting numeric;
begin
  if new.variant_id is null then return new; end if;
  select p.name, pv.track_stock, pv.name size, pv.advance_booking_limit lim into v_p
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
    if v_p.lim is not null then
      perform 1 from public.product_variants where id = new.variant_id for update; -- one booking decision at a time per size
      select coalesce(sum(oi.quantity), 0) into v_waiting from public.order_items oi join public.orders o on o.id = oi.order_id
      where oi.variant_id = new.variant_id and oi.fulfilment_status = 'awaiting_procurement' and o.status not in ('cancelled', 'refunded', 'delivered');
      if v_waiting + new.quantity > v_p.lim then
        raise exception 'Only % more of % (%) can be booked for Advance delivery right now. Reduce the quantity to continue.',
          trim(to_char(greatest(v_p.lim - v_waiting, 0), 'FM999999990.###')), v_p.name, v_p.size using errcode = '22023';
      end if;
    end if;
    new.fulfilment_status := 'awaiting_procurement';
    return new;
  end if;
  select greatest(0, coalesce(max(quantity_on_hand - quantity_reserved), 0)) into v_avail from public.inventory where variant_id = new.variant_id;
  if v_avail <= 0 then
    raise exception '% (%) is out of stock. Remove it from your basket to continue.', v_p.name, v_p.size using errcode = '22023';
  end if;
  raise exception 'Only % left of % (%). Reduce the quantity to continue.', trim(to_char(v_avail, 'FM999999990.###')), v_p.name, v_p.size using errcode = '22023';
end $$;
revoke all on function private.order_item_reserves_stock() from public, anon, authenticated;

-- 8-argument checkout: as 20261201100000, plus the auto-confirm decision for COD orders at the end.
create or replace function public.create_order_from_cart(p_user_id uuid, p_address_id uuid, p_delivery_zone_id uuid, p_delivery_slot_id uuid, p_payment_method text, p_customer_note text, p_requested_delivery_date date, p_delivery_type text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_result jsonb;
  v_order_id uuid;
  v_slot public.delivery_slots%rowtype;
  v_taken integer;
  v_now_ist timestamp := now() at time zone 'Asia/Kolkata';
  v_confirm text;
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

  perform set_config('taaja.delivery_type', p_delivery_type, true);
  v_result := public.create_order_from_cart(p_user_id, p_address_id, p_delivery_zone_id,
                                            p_delivery_slot_id, p_payment_method, p_customer_note);
  v_order_id := (v_result->>'order_id')::uuid;

  update public.orders
    set delivery_date = p_requested_delivery_date, delivery_type = p_delivery_type
  where id = v_order_id;

  v_confirm := private.try_auto_confirm(v_order_id); -- 2 Dec 2026
  return v_result || jsonb_build_object('delivery_date', p_requested_delivery_date, 'delivery_type', p_delivery_type,
                                        'confirmation', v_confirm);
end;
$function$;

-- 3. Prepaid bulk (bargain) orders ---------------------------------------------------------------------------------
alter table public.bargain_requests add column if not exists payment_due_at timestamptz;
alter table public.bargain_requests add column if not exists order_id uuid references public.orders(id);
alter table public.orders add column if not exists bargain_request_id uuid references public.bargain_requests(id);
create unique index if not exists orders_one_open_per_bargain on public.orders (bargain_request_id)
  where bargain_request_id is not null and status not in ('cancelled', 'refunded');
do $$ begin
  alter table public.orders add constraint orders_bargain_prepaid_only check (bargain_request_id is null or payment_method = 'razorpay');
exception when duplicate_object then null; end $$;

-- An accepted offer gets a payment window (default 24 hours, or the counter-offer's own expiry if later).
create or replace function private.bargain_payment_window()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.status in ('approved', 'accepted') and old.status not in ('approved', 'accepted') then
    new.payment_due_at := greatest(now() + interval '24 hours', coalesce(new.expires_at, now()));
  end if;
  return new;
end $$;
revoke all on function private.bargain_payment_window() from public, anon, authenticated;
drop trigger if exists bargain_requests_payment_window on public.bargain_requests;
create trigger bargain_requests_payment_window before update of status on public.bargain_requests
  for each row execute function private.bargain_payment_window();

create or replace function public.create_bargain_order(p_user_id uuid, p_bargain_id uuid, p_address_id uuid, p_delivery_zone_id uuid,
  p_delivery_type text, p_delivery_date date, p_delivery_slot_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare b public.bargain_requests%rowtype; v record; a public.addresses%rowtype; z public.delivery_zones%rowtype; o public.orders%rowtype;
  v_packs numeric; v_fee integer; v_order uuid := gen_random_uuid(); v_number text;
begin
  select * into b from public.bargain_requests where id = p_bargain_id and user_id = p_user_id for update;
  if not found then raise exception 'Bulk offer not found' using errcode = 'P0002'; end if;
  if b.status not in ('approved', 'accepted') then raise exception 'This bulk offer is not waiting for payment' using errcode = '22023'; end if;
  if b.order_id is not null then
    select * into o from public.orders where id = b.order_id;
    if found and o.status <> 'cancelled' then -- repeated request: the same order, never a second one
      return jsonb_build_object('order_id', o.id, 'order_number', o.order_number, 'total_paise', o.total_paise, 'duplicate', true,
                                'payment_status', o.payment_status);
    end if;
  end if;
  if b.payment_due_at is null or b.payment_due_at <= now() then
    update public.bargain_requests set status = 'expired' where id = b.id;
    insert into public.bargain_offer_history (bargain_request_id, actor_role, action, amount_paise) values (b.id, 'system', 'expired', b.agreed_total_paise);
    return jsonb_build_object('expired', true);
  end if;
  if p_delivery_type not in ('same_day', 'advance') or p_delivery_date is null then raise exception 'Choose Instant or Advance delivery and a date' using errcode = '22023'; end if;
  select pv.quantity, pv.unit, pv.is_active, pv.is_available, p.is_active p_active into v
  from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = b.variant_id;
  if not found or not v.is_active or not v.p_active or not v.is_available then raise exception 'This product is not available right now' using errcode = '22023'; end if;
  v_packs := case when v.unit = 'g' then b.quantity_kg * 1000 / v.quantity else b.quantity_kg / v.quantity end;
  select * into a from public.addresses where id = p_address_id and user_id = p_user_id;
  if not found then raise exception 'Delivery address not found' using errcode = 'P0002'; end if;
  select * into z from public.delivery_zones where id = p_delivery_zone_id and is_active;
  if not found then raise exception 'Delivery is not available for this area' using errcode = '22023'; end if;
  -- The negotiated price is final; the delivery fee follows the area's normal rule.
  v_fee := case when z.free_delivery_min_paise is not null and b.agreed_total_paise >= z.free_delivery_min_paise then 0 else z.delivery_fee_paise end;
  v_number := 'TMB-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDD') || '-' || upper(substr(replace(v_order::text, '-', ''), 1, 8));
  perform set_config('taaja.delivery_type', p_delivery_type, true);
  insert into public.orders (id, order_number, user_id, address_id, delivery_zone_id, delivery_slot_id, status, payment_status, payment_method,
    subtotal_paise, discount_paise, delivery_fee_paise, tax_paise, total_paise, delivery_address_snapshot, delivery_date, delivery_type, bargain_request_id)
  values (v_order, v_number, p_user_id, p_address_id, p_delivery_zone_id, p_delivery_slot_id, 'pending', 'pending', 'razorpay',
    b.agreed_total_paise, 0, v_fee, 0, b.agreed_total_paise + v_fee,
    jsonb_build_object('recipient_name', a.recipient_name, 'phone', a.phone, 'address_line1', a.address_line1, 'address_line2', a.address_line2,
      'landmark', a.landmark, 'area', a.area, 'city', a.city, 'state', a.state, 'pincode', a.pincode, 'latitude', a.latitude, 'longitude', a.longitude),
    p_delivery_date, p_delivery_type, b.id);
  insert into public.order_items (order_id, variant_id, product_name, variant_name, quantity, unit_price_paise, line_total_paise)
  values (v_order, b.variant_id, b.product_name, b.variant_name || ' · bulk ' || trim(to_char(b.quantity_kg, 'FM9990.0')) || ' kg', v_packs,
          round(b.agreed_total_paise / v_packs)::integer, b.agreed_total_paise);
  insert into public.payments (order_id, provider, amount_paise, currency, status) values (v_order, 'razorpay', b.agreed_total_paise + v_fee, 'INR', 'created');
  update public.bargain_requests set order_id = v_order where id = b.id;
  perform set_config('taaja.delivery_type', '', true);
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (p_user_id, 'bargain_order_created', 'order', v_order, jsonb_build_object('bargain_request_id', b.id, 'total_paise', b.agreed_total_paise + v_fee));
  return jsonb_build_object('order_id', v_order, 'order_number', v_number, 'total_paise', b.agreed_total_paise + v_fee, 'delivery_fee_paise', v_fee,
    'fulfilment', (select fulfilment_status from public.order_items where order_id = v_order limit 1));
end;
$function$;
revoke all on function public.create_bargain_order(uuid, uuid, uuid, uuid, text, date, uuid) from public, anon, authenticated;
grant execute on function public.create_bargain_order(uuid, uuid, uuid, uuid, text, date, uuid) to service_role;

-- Offers not paid in time expire; an unpaid bulk order for them is cancelled (nothing goes into the basket).
create or replace function public.expire_bargain_offers()
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare b record; n integer := 0;
begin
  for b in select br.id, br.order_id, br.agreed_total_paise from public.bargain_requests br
           where br.status in ('approved', 'accepted') and br.payment_due_at <= now()
             and not exists (select 1 from public.orders o where o.id = br.order_id and o.payment_status in ('paid', 'authorized', 'partially_refunded', 'refunded'))
           for update of br skip locked
  loop
    if b.order_id is not null then perform public.expire_unpaid_online_order(b.order_id, 'Bulk offer expired before payment'); end if;
    update public.bargain_requests set status = 'expired' where id = b.id;
    insert into public.bargain_offer_history (bargain_request_id, actor_role, action, amount_paise) values (b.id, 'system', 'expired', b.agreed_total_paise);
    n := n + 1;
  end loop;
  return jsonb_build_object('expired', n);
end;
$function$;
revoke all on function public.expire_bargain_offers() from public, anon, authenticated;
grant execute on function public.expire_bargain_offers() to service_role;

-- Unpaid online order expiry: as 20261201100000; bulk orders put nothing back into the basket.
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
  if v_order.bargain_request_id is null then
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
        insert into public.cart_items (cart_id, variant_id, quantity, delivery_mode) values (v_cart, v_item.variant_id, least(v_item.q, 50), null)
        on conflict (cart_id, variant_id, coalesce(delivery_mode, '')) do update set quantity = least(public.cart_items.quantity + excluded.quantity, 50), updated_at = now()
        where public.cart_items.quantity <= 50;
      end;
      v_restored := v_restored + 1;
    end loop;
  end if;
  if v_order.checkout_group_id is not null and not exists (select 1 from public.orders where checkout_group_id = v_order.checkout_group_id and status <> 'cancelled') then
    update public.checkout_groups set payment_status = case when payment_status = 'pending' then 'cancelled' else payment_status end, updated_at = now()
    where id = v_order.checkout_group_id and payment_status in ('pending', 'failed');
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'order_payment_expired', 'order', p_order_id, jsonb_build_object('reason', p_reason, 'basket_lines_restored', v_restored));
  return jsonb_build_object('order_id', p_order_id, 'expired', true, 'basket_lines_restored', v_restored);
end;
$function$;

-- 4. Notification outbox (dry run) ---------------------------------------------------------------------------------
create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  event text not null,
  user_id uuid references auth.users(id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'dry_run' check (status in ('dry_run', 'queued', 'sent', 'failed')),
  created_at timestamptz not null default now()
);
create index if not exists notification_outbox_entity_idx on public.notification_outbox (entity_id, created_at);
alter table public.notification_outbox enable row level security;
revoke all on public.notification_outbox from anon, authenticated;
grant select on public.notification_outbox to authenticated;
drop policy if exists "staff read notifications" on public.notification_outbox;
create policy "staff read notifications" on public.notification_outbox for select to authenticated using ((select private.has_any_role(array['admin','manager'])));
drop policy if exists "own notifications" on public.notification_outbox;
create policy "own notifications" on public.notification_outbox for select to authenticated using (user_id = (select auth.uid()));

create or replace function private.notify_bargain_change()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_event text;
begin
  v_event := case when tg_op = 'INSERT' then 'bargain_submitted'
                  when new.status = old.status then null
                  when new.status = 'approved' then 'bargain_accepted'
                  when new.status = 'accepted' then 'bargain_counter_accepted'
                  when new.status = 'countered' then 'bargain_countered'
                  when new.status = 'rejected' then 'bargain_rejected'
                  when new.status = 'expired' then 'bargain_offer_expired' end;
  if v_event is not null then
    insert into public.notification_outbox (event, user_id, entity_type, entity_id, payload)
    values (v_event, new.user_id, 'bargain_request', new.id, jsonb_build_object('status', new.status, 'agreed_total_paise', new.agreed_total_paise,
            'counter_total_paise', new.counter_total_paise, 'payment_due_at', new.payment_due_at));
  end if;
  return null;
end $$;
revoke all on function private.notify_bargain_change() from public, anon, authenticated;
drop trigger if exists bargain_requests_notify on public.bargain_requests;
create trigger bargain_requests_notify after insert or update of status on public.bargain_requests
  for each row execute function private.notify_bargain_change();

create or replace function private.notify_order_change()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_event text;
begin
  if new.payment_status is distinct from old.payment_status and new.payment_status in ('paid', 'failed') then
    insert into public.notification_outbox (event, user_id, entity_type, entity_id, payload)
    values (case new.payment_status when 'paid' then 'payment_confirmed' else 'payment_failed' end, new.user_id, 'order', new.id,
            jsonb_build_object('order_number', new.order_number, 'total_paise', new.total_paise));
  end if;
  if new.status is distinct from old.status then
    v_event := case new.status when 'confirmed' then 'order_confirmed' when 'out_for_delivery' then 'order_dispatched'
                               when 'delivered' then 'order_delivered' when 'cancelled' then 'order_cancelled' end;
    if v_event is not null then
      insert into public.notification_outbox (event, user_id, entity_type, entity_id, payload)
      values (v_event, new.user_id, 'order', new.id, jsonb_build_object('order_number', new.order_number, 'delivery_type', new.delivery_type));
    end if;
  end if;
  return null;
end $$;
revoke all on function private.notify_order_change() from public, anon, authenticated;
drop trigger if exists orders_notify on public.orders;
create trigger orders_notify after update of status, payment_status on public.orders
  for each row execute function private.notify_order_change();
