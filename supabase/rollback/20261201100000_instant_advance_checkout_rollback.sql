-- Rollback for 20261201100000_instant_advance_checkout.sql.
-- Refuses while the new features hold data that would be lost or left inconsistent:
--   checkout groups, Advance bookings still waiting for stock or allocated, or two basket lines for the same size.
-- Never deletes orders, order lines, payments or audit rows. The changed functions are restored to their previous
-- versions (copied below from the migrations named).
do $$ begin
  if exists (select 1 from public.checkout_groups) then
    raise exception 'Rollback refused: checkout groups exist (orders are linked to them)';
  end if;
  if exists (select 1 from public.order_items where fulfilment_status in ('awaiting_procurement', 'allocated')) then
    raise exception 'Rollback refused: Advance bookings are waiting for or were allocated stock';
  end if;
  if exists (select 1 from public.cart_items group by cart_id, variant_id having count(*) > 1) then
    raise exception 'Rollback refused: some baskets hold the same size as both Instant and Advance';
  end if;
end $$;
drop function if exists public.create_checkout_group(uuid, uuid, uuid, text, text, uuid, date, uuid, date, integer, text, text);
drop function if exists public.attach_razorpay_group(uuid, uuid, text, integer);
drop function if exists private.apply_group_payment(uuid, text, text, text, text, integer, text, integer, jsonb);
drop function if exists public.allocate_incoming_inventory(uuid, uuid);
drop function if exists public.get_available_delivery_slots(uuid, date, text);
drop trigger if exists cart_items_mode_allowed on public.cart_items;
drop function if exists private.cart_line_mode_allowed();

-- restored from 20261118170000_cart_quantity_limit.sql
create or replace function public.create_order_from_cart(
  p_user_id uuid, p_address_id uuid, p_delivery_zone_id uuid, p_delivery_slot_id uuid,
  p_payment_method text, p_customer_note text, p_requested_delivery_date date, p_delivery_type text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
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

  v_result := public.create_order_from_cart(p_user_id, p_address_id, p_delivery_zone_id,
                                            p_delivery_slot_id, p_payment_method, p_customer_note);
  v_order_id := (v_result->>'order_id')::uuid;

  update public.orders
    set delivery_date = p_requested_delivery_date, delivery_type = p_delivery_type
  where id = v_order_id;

  return v_result || jsonb_build_object('delivery_date', p_requested_delivery_date, 'delivery_type', p_delivery_type);
end;
$function$;

-- restored from 20261121110000_online_payments.sql
create or replace function public.apply_order_payment(
  p_source text, p_event_id text, p_event_type text, p_razorpay_order_id text, p_razorpay_payment_id text,
  p_amount_paise integer, p_outcome text, p_refunded_paise integer, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_pay public.payments%rowtype; v_order public.orders%rowtype; v_inserted integer; v_result text;
  v_refund_total integer;
begin
  if p_source not in ('verify', 'webhook', 'reconcile') or p_outcome not in ('captured', 'authorized', 'failed', 'refunded') then
    raise exception 'Invalid payment update' using errcode = '22023';
  end if;
  if p_event_id is not null then
    insert into public.payment_webhook_events (event_id, event_type, payload)
    values (p_event_id, coalesce(p_event_type, 'payment'), coalesce(p_payload, '{}'::jsonb)) on conflict (event_id) do nothing;
    get diagnostics v_inserted = row_count;
    if v_inserted = 0 then return jsonb_build_object('duplicate', true); end if;
  end if;

  select * into v_pay from public.payments where provider = 'razorpay' and provider_order_id = p_razorpay_order_id for update;
  if not found then
    -- Not a TaajaMandi order payment (for example a membership subscription invoice): record and ignore.
    if p_event_id is not null then update public.payment_webhook_events set processed = true where event_id = p_event_id; end if;
    return jsonb_build_object('ignored', true);
  end if;
  select * into v_order from public.orders where id = v_pay.order_id for update;

  if p_outcome = 'captured' then
    if p_amount_paise is distinct from v_order.total_paise then
      v_result := 'amount_mismatch';
    elsif v_order.payment_status in ('paid', 'partially_refunded', 'refunded') then
      if v_pay.provider_payment_id = p_razorpay_payment_id then v_result := 'already_paid';
      else
        -- A second successful payment for the same order: keep a record so the store can refund it.
        insert into public.payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, raw_response, paid_at)
        values (v_order.id, 'razorpay', null, p_razorpay_payment_id, p_amount_paise, 'INR', 'captured', p_payload, now())
        on conflict (provider_payment_id) do nothing;
        v_result := 'duplicate_payment_refund_required';
      end if;
    else
      update public.payments set status = 'captured', provider_payment_id = p_razorpay_payment_id, raw_response = p_payload,
        paid_at = coalesce(paid_at, now()), updated_at = now() where id = v_pay.id;
      update public.orders set payment_status = 'paid', updated_at = now() where id = v_order.id;
      v_result := case when v_order.status = 'cancelled' then 'paid_after_cancellation_refund_required' else 'paid' end;
    end if;
  elsif p_outcome = 'authorized' then
    if v_order.payment_status in ('pending', 'failed') then
      update public.payments set status = 'authorized', provider_payment_id = p_razorpay_payment_id, raw_response = p_payload, updated_at = now() where id = v_pay.id;
      update public.orders set payment_status = 'authorized', updated_at = now() where id = v_order.id;
      v_result := 'authorized';
    else v_result := 'ignored_' || v_order.payment_status; end if;
  elsif p_outcome = 'failed' then
    if v_order.payment_status in ('pending', 'authorized', 'failed') then
      update public.payments set status = 'failed', raw_response = p_payload, updated_at = now() where id = v_pay.id;
      update public.orders set payment_status = 'failed', updated_at = now() where id = v_order.id;
      v_result := 'failed';
    else v_result := 'ignored_' || v_order.payment_status; end if; -- an earlier failed attempt never undoes a payment
  else -- refunded (full or partial), from the refund webhook or reconciliation
    v_refund_total := greatest(coalesce(p_refunded_paise, 0), 0);
    if v_order.payment_status not in ('paid', 'partially_refunded', 'refunded') then v_result := 'ignored_not_paid';
    else
      update public.payments set status = case when v_refund_total >= v_pay.amount_paise then 'refunded' else status end,
        raw_response = p_payload, updated_at = now() where id = v_pay.id;
      update public.orders set payment_status = case when v_refund_total >= v_order.total_paise then 'refunded' else 'partially_refunded' end,
        updated_at = now() where id = v_order.id;
      v_result := case when v_refund_total >= v_order.total_paise then 'refunded' else 'partially_refunded' end;
    end if;
  end if;

  if p_event_id is not null then update public.payment_webhook_events set processed = true where event_id = p_event_id; end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'order_payment_' || v_result, 'order', v_order.id,
          jsonb_build_object('source', p_source, 'event_id', p_event_id, 'razorpay_order_id', p_razorpay_order_id,
                             'razorpay_payment_id', p_razorpay_payment_id, 'amount_paise', p_amount_paise));
  return jsonb_build_object('order_id', v_order.id, 'result', v_result, 'payment_status',
                            (select payment_status from public.orders where id = v_order.id));
end;
$function$;

-- restored from 20261121110000_online_payments.sql
create or replace function public.expire_unpaid_online_order(p_order_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_order public.orders%rowtype; v_cart uuid; v_item record; v_restored integer := 0;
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
  for v_item in select variant_id, sum(quantity)::integer q from public.order_items
                where order_id = p_order_id and variant_id is not null and promo_type is null group by variant_id loop
    insert into public.cart_items (cart_id, variant_id, quantity) values (v_cart, v_item.variant_id, least(v_item.q, 50))
    on conflict (cart_id, variant_id) do update set quantity = least(public.cart_items.quantity + excluded.quantity, 50), updated_at = now()
    where public.cart_items.quantity <= 50;
    v_restored := v_restored + 1;
  end loop;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'order_payment_expired', 'order', p_order_id, jsonb_build_object('reason', p_reason, 'basket_lines_restored', v_restored));
  return jsonb_build_object('order_id', p_order_id, 'expired', true, 'basket_lines_restored', v_restored);
end;
$function$;

-- restored from 20261121100000_cart_guest_merge.sql
create or replace function public.merge_guest_cart(p_merge_id text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user uuid := auth.uid();
  v_cart_id uuid;
  v_item jsonb;
  v_variant uuid;
  v_qty numeric;
  v_existing public.cart_items%rowtype;
  v_new integer;
  v_applied integer := 0;
  v_capped jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_inserted integer;
begin
  if v_user is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_merge_id is null or char_length(p_merge_id) not between 8 and 80 then
    raise exception 'Invalid basket merge id' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'Invalid guest basket' using errcode = '22023';
  end if;

  insert into public.carts (user_id) values (v_user) on conflict (user_id) do nothing;
  select id into v_cart_id from public.carts where user_id = v_user for update;

  insert into public.cart_merges (cart_id, merge_id) values (v_cart_id, p_merge_id) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object('merged', false, 'duplicate', true, 'cart_id', v_cart_id);
  end if;

  for v_item in select x from jsonb_array_elements(p_items) x
  loop
    begin
      v_variant := (v_item ->> 'variant_id')::uuid;
      v_qty := (v_item ->> 'quantity')::numeric;
    exception when others then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_item ->> 'variant_id', 'reason', 'invalid'));
      continue;
    end;
    if v_variant is null or v_qty is null or v_qty <> trunc(v_qty) or v_qty < 1 or v_qty > 50 then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'invalid_quantity'));
      continue;
    end if;
    if not exists (select 1 from public.product_variants pv join public.products p on p.id = pv.product_id
                   where pv.id = v_variant and pv.is_active and p.is_active) then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'not_available'));
      continue;
    end if;
    select * into v_existing from public.cart_items where cart_id = v_cart_id and variant_id = v_variant for update;
    if not found then
      insert into public.cart_items (cart_id, variant_id, quantity) values (v_cart_id, v_variant, v_qty);
      v_applied := v_applied + 1;
    elsif v_existing.quantity <> trunc(v_existing.quantity) or v_existing.quantity < 1 or v_existing.quantity > 50 then
      -- A corrupted account line is never "repaired" by adding to it; the customer resolves it explicitly.
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'existing_line_needs_attention'));
    else
      v_new := (v_existing.quantity + v_qty)::integer;
      if v_new > 50 then
        v_capped := v_capped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'requested', v_new));
        v_new := 50;
      end if;
      update public.cart_items set quantity = v_new, updated_at = now() where id = v_existing.id;
      v_applied := v_applied + 1;
    end if;
  end loop;

  update public.cart_merges set lines_applied = v_applied where cart_id = v_cart_id and merge_id = p_merge_id;
  return jsonb_build_object('merged', true, 'duplicate', false, 'cart_id', v_cart_id, 'applied', v_applied,
                            'capped', v_capped, 'skipped', v_skipped);
end;
$function$;

-- restored from 20261128100000_inventory_delivery_controls.sql
create or replace function private.order_item_reserves_stock()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_p record; v_avail numeric;
begin
  if new.variant_id is null then return new; end if;
  select p.name, pv.track_stock, pv.name size into v_p
  from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = new.variant_id;
  if v_p.track_stock then
    update public.inventory set quantity_reserved = quantity_reserved + new.quantity, updated_at = now()
    where variant_id = new.variant_id and quantity_on_hand - quantity_reserved >= new.quantity;
    if not found then
      select greatest(0, coalesce(max(quantity_on_hand - quantity_reserved), 0)) into v_avail from public.inventory where variant_id = new.variant_id;
      if v_avail <= 0 then
        raise exception '% (%) is out of stock. Remove it from your basket to continue.', v_p.name, v_p.size using errcode = '22023';
      end if;
      raise exception 'Only % left of % (%). Reduce the quantity to continue.', trim(to_char(v_avail, 'FM999999990.###')), v_p.name, v_p.size using errcode = '22023';
    end if;
    insert into public.inventory_reservations (order_id, variant_id, quantity) values (new.order_id, new.variant_id, new.quantity)
    on conflict (order_id, variant_id) do update set quantity = public.inventory_reservations.quantity + excluded.quantity;
    insert into public.inventory_transactions (variant_id, transaction_type, quantity_delta, reference_type, reference_id, notes)
    values (new.variant_id, 'reservation', new.quantity, 'order', new.order_id, 'Reserved at checkout');
  end if;
  return new;
end $$;

drop function if exists private.pending_delivery_type(uuid);
alter table public.orders drop column if exists checkout_group_id;
drop table if exists public.checkout_groups;
drop index if exists public.order_items_awaiting_idx;
alter table public.order_items drop column if exists fulfilment_status;
drop index if exists public.cart_items_line_key;
alter table public.cart_items drop column if exists delivery_mode;
alter table public.cart_items add constraint cart_items_cart_id_variant_id_key unique (cart_id, variant_id);
