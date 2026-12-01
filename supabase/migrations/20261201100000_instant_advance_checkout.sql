-- Instant + Advance delivery (1 Dec 2026): basket lines carry a delivery mode; a mixed basket becomes one checkout
-- group (one payment) with an Instant (same_day) child order and an Advance child order; Advance bookings of tracked
-- sizes with no stock wait for procurement and are allocated oldest-first when stock arrives.
-- QA first. Backward compatible: older basket lines (mode null) and single-mode checkouts keep the existing path.
-- Rollback: supabase/rollback/20261201100000_instant_advance_checkout_rollback.sql

-- 1. Basket lines: delivery mode -----------------------------------------------------------------------------------
alter table public.cart_items add column if not exists delivery_mode text;
do $$ begin
  alter table public.cart_items add constraint cart_items_delivery_mode_check check (delivery_mode is null or delivery_mode in ('instant','advance'));
exception when duplicate_object then null; end $$;
alter table public.cart_items drop constraint if exists cart_items_cart_id_variant_id_key;
create unique index if not exists cart_items_line_key on public.cart_items (cart_id, variant_id, coalesce(delivery_mode, ''));

-- A line may only use a mode the product allows; Instant needs stock for tracked sizes (checkout re-checks atomically).
create or replace function private.cart_line_mode_allowed()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_p record; v_avail numeric;
begin
  if new.delivery_mode is null then return new; end if;
  select p.name, p.instant_delivery_enabled, p.next_day_delivery_enabled, pv.track_stock into v_p
  from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = new.variant_id;
  if new.delivery_mode = 'instant' and not v_p.instant_delivery_enabled then
    raise exception '% is not available for Instant delivery.', v_p.name using errcode = '22023';
  end if;
  if new.delivery_mode = 'advance' and not v_p.next_day_delivery_enabled then
    raise exception '% is not available for Advance delivery.', v_p.name using errcode = '22023';
  end if;
  if new.delivery_mode = 'instant' and v_p.track_stock then
    select greatest(0, coalesce(max(quantity_on_hand - quantity_reserved), 0)) into v_avail from public.inventory where variant_id = new.variant_id;
    if v_avail < new.quantity then
      raise exception '% has only % left for Instant delivery.', v_p.name, trim(to_char(v_avail, 'FM999999990.###')) using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.cart_line_mode_allowed() from public, anon, authenticated;
drop trigger if exists cart_items_mode_allowed on public.cart_items;
create trigger cart_items_mode_allowed before insert or update of delivery_mode, quantity, variant_id on public.cart_items
  for each row execute function private.cart_line_mode_allowed();

-- 2. Order lines: fulfilment status for tracked sizes --------------------------------------------------------------
alter table public.order_items add column if not exists fulfilment_status text;
do $$ begin
  alter table public.order_items add constraint order_items_fulfilment_status_check check (fulfilment_status is null or fulfilment_status in ('reserved','awaiting_procurement','allocated'));
exception when duplicate_object then null; end $$;
create index if not exists order_items_awaiting_idx on public.order_items (variant_id, created_at) where fulfilment_status = 'awaiting_procurement';

-- The requested delivery type for the order being created (set by create_order_from_cart before its lines are
-- inserted; the order's own delivery_type is updated afterwards).
create or replace function private.pending_delivery_type(p_order_id uuid)
returns text language sql stable security definer set search_path to '' as $$
  select coalesce(nullif(current_setting('taaja.delivery_type', true), ''), (select delivery_type from public.orders where id = p_order_id));
$$;
revoke all on function private.pending_delivery_type(uuid) from public, anon, authenticated;

-- Tracked sizes: Instant reserves atomically or refuses; Advance reserves if stock exists, otherwise waits for
-- procurement (no reservation, no negative stock). Untracked sizes: unchanged (no reservation).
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
revoke all on function private.order_item_reserves_stock() from public, anon, authenticated;

-- 8-argument checkout: unchanged except that it records the requested delivery type for the stock trigger.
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

-- 3. Checkout groups (one payment, separate fulfilment orders) -----------------------------------------------------
create table if not exists public.checkout_groups (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null,
  payment_method text not null check (payment_method in ('cod','razorpay')),
  total_paise integer not null check (total_paise >= 0),
  delivery_fee_paise integer not null default 0 check (delivery_fee_paise >= 0),
  payment_status text not null default 'pending' check (payment_status in ('pending','authorized','paid','failed','partially_refunded','refunded','cancelled')),
  provider_order_id text unique,
  provider_payment_id text unique,
  raw_response jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
alter table public.checkout_groups enable row level security;
drop policy if exists "own checkout groups" on public.checkout_groups;
create policy "own checkout groups" on public.checkout_groups for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "staff read checkout groups" on public.checkout_groups;
create policy "staff read checkout groups" on public.checkout_groups for select to authenticated using ((select private.has_any_role(array['admin','manager'])));
revoke insert, update, delete on public.checkout_groups from anon, authenticated;
alter table public.orders add column if not exists checkout_group_id uuid references public.checkout_groups(id);
create index if not exists orders_checkout_group_idx on public.orders (checkout_group_id) where checkout_group_id is not null;

create or replace function public.create_checkout_group(
  p_user_id uuid, p_address_id uuid, p_delivery_zone_id uuid, p_payment_method text, p_customer_note text,
  p_instant_slot_id uuid, p_instant_date date, p_advance_slot_id uuid, p_advance_date date,
  p_expected_total_paise integer, p_coupon_code text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_cart uuid; v_existing public.checkout_groups%rowtype; v_group uuid := gen_random_uuid(); v_ref text;
  v_has_instant boolean; v_has_advance boolean; v_parked jsonb; v_inst jsonb; v_adv jsonb;
  v_zone public.delivery_zones%rowtype; v_goods integer; v_fee integer; v_waived boolean; v_first uuid; v_keep uuid;
  v_total integer; o record; v_orders jsonb := '[]'::jsonb;
begin
  if p_payment_method not in ('cod','razorpay') then raise exception 'Unsupported payment method' using errcode = '22023'; end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 80 then
    raise exception 'Invalid checkout request' using errcode = '22023';
  end if;
  -- Repeated submission (double tap, retry after a timeout): return the checkout already created.
  select * into v_existing from public.checkout_groups where user_id = p_user_id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('group_id', v_existing.id, 'reference', v_existing.reference, 'total_paise', v_existing.total_paise,
      'delivery_fee_paise', v_existing.delivery_fee_paise, 'payment_method', v_existing.payment_method, 'duplicate', true,
      'orders', (select coalesce(jsonb_agg(jsonb_build_object('order_id', id, 'order_number', order_number, 'delivery_type', delivery_type,
        'delivery_date', delivery_date, 'total_paise', total_paise) order by delivery_type desc), '[]'::jsonb) from public.orders where checkout_group_id = v_existing.id));
  end if;

  select id into v_cart from public.carts where user_id = p_user_id for update;
  if v_cart is null or not exists (select 1 from public.cart_items where cart_id = v_cart) then
    raise exception 'Your cart is empty' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.cart_items where cart_id = v_cart and delivery_mode is null) then
    raise exception 'Choose Instant or Advance delivery for every item in your basket.' using errcode = '22023';
  end if;
  v_has_instant := exists (select 1 from public.cart_items where cart_id = v_cart and delivery_mode = 'instant');
  v_has_advance := exists (select 1 from public.cart_items where cart_id = v_cart and delivery_mode = 'advance');
  if v_has_instant and (p_instant_date is null or p_instant_date <> (now() at time zone 'Asia/Kolkata')::date) then
    raise exception 'Instant delivery is for today.' using errcode = '22023';
  end if;
  if v_has_advance and p_advance_date is null then raise exception 'Choose a date for Advance delivery.' using errcode = '22023'; end if;
  select * into v_zone from public.delivery_zones where id = p_delivery_zone_id and is_active;
  if not found then raise exception 'Delivery is not available for this pincode' using errcode = '22023'; end if;

  -- Instant child first: park the Advance lines, create the order from the Instant lines, then put them back.
  select coalesce(jsonb_agg(jsonb_build_object('variant_id', variant_id, 'quantity', quantity)), '[]'::jsonb) into v_parked
  from public.cart_items where cart_id = v_cart and delivery_mode = 'advance';
  if v_has_instant then
    delete from public.cart_items where cart_id = v_cart and delivery_mode = 'advance';
    v_inst := public.create_order_from_cart_v3(p_user_id, p_address_id, p_delivery_zone_id, p_instant_slot_id, p_payment_method,
                                               p_customer_note, p_instant_date, 'same_day', null, p_coupon_code);
    insert into public.cart_items (cart_id, variant_id, quantity, delivery_mode)
    select v_cart, (x ->> 'variant_id')::uuid, (x ->> 'quantity')::numeric, 'advance' from jsonb_array_elements(v_parked) x;
  end if;
  if v_has_advance then
    v_adv := public.create_order_from_cart_v3(p_user_id, p_address_id, p_delivery_zone_id, p_advance_slot_id, p_payment_method,
                                              p_customer_note, p_advance_date, 'advance', null, case when v_has_instant then null else p_coupon_code end);
  end if;
  perform set_config('taaja.delivery_type', '', true);

  -- One delivery fee for the whole checkout (combined goods value), charged on the first child; a membership free
  -- delivery counts once.
  select coalesce(sum(subtotal_paise - discount_paise), 0)::integer into v_goods from public.orders
  where id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid);
  if v_zone.free_delivery_min_paise is not null and v_goods >= v_zone.free_delivery_min_paise then
    -- the combined basket already qualifies for free delivery: no membership benefit is used
    v_keep := null;
  else
    select l.id into v_keep from public.membership_ledger l
    where l.entry = 'consume' and l.order_id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid)
    order by l.created_at, l.id limit 1;
  end if;
  v_waived := v_keep is not null;
  delete from public.membership_ledger where entry = 'consume' and id is distinct from v_keep
    and order_id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid);
  v_fee := case when v_waived then 0
                when v_zone.free_delivery_min_paise is not null and v_goods >= v_zone.free_delivery_min_paise then 0
                else v_zone.delivery_fee_paise end;
  v_first := coalesce((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid);
  for o in select id, delivery_fee_paise from public.orders where id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid) for update loop
    if o.delivery_fee_paise <> (case when o.id = v_first then v_fee else 0 end) then
      update public.orders set total_paise = total_paise - delivery_fee_paise + case when o.id = v_first then v_fee else 0 end,
        delivery_fee_paise = case when o.id = v_first then v_fee else 0 end, updated_at = now() where id = o.id;
      update public.payments set amount_paise = (select total_paise from public.orders where id = o.id), updated_at = now()
      where order_id = o.id and status = 'created';
    end if;
  end loop;

  select coalesce(sum(total_paise), 0)::integer into v_total from public.orders
  where id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid);
  if p_expected_total_paise is not null and v_total <> p_expected_total_paise then
    raise exception 'Prices or offers changed while you were checking out: the total is now Rs %. Please review your basket and try again.',
      to_char(v_total::numeric / 100, 'FM999999990.00') using errcode = '22023';
  end if;

  v_ref := 'TMG-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDD') || '-' || upper(substr(replace(v_group::text, '-', ''), 1, 8));
  insert into public.checkout_groups (id, reference, user_id, idempotency_key, payment_method, total_paise, delivery_fee_paise)
  values (v_group, v_ref, p_user_id, p_idempotency_key, p_payment_method, v_total, v_fee);
  update public.orders set checkout_group_id = v_group where id in ((v_inst ->> 'order_id')::uuid, (v_adv ->> 'order_id')::uuid);
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (p_user_id, 'checkout_group_created', 'checkout_group', v_group,
          jsonb_build_object('reference', v_ref, 'total_paise', v_total, 'delivery_fee_paise', v_fee, 'payment_method', p_payment_method));
  select jsonb_agg(jsonb_build_object('order_id', id, 'order_number', order_number, 'delivery_type', delivery_type, 'delivery_date', delivery_date,
                   'total_paise', total_paise, 'delivery_fee_paise', delivery_fee_paise) order by delivery_type desc) into v_orders
  from public.orders where checkout_group_id = v_group;
  return jsonb_build_object('group_id', v_group, 'reference', v_ref, 'total_paise', v_total, 'delivery_fee_paise', v_fee,
                            'payment_method', p_payment_method, 'orders', v_orders,
                            'instant', v_inst, 'advance', v_adv);
end;
$function$;
revoke all on function public.create_checkout_group(uuid, uuid, uuid, text, text, uuid, date, uuid, date, integer, text, text) from public, anon, authenticated;
grant execute on function public.create_checkout_group(uuid, uuid, uuid, text, text, uuid, date, uuid, date, integer, text, text) to service_role;

-- 4. Payments for a group -------------------------------------------------------------------------------------------
create or replace function public.attach_razorpay_group(p_user_id uuid, p_group_id uuid, p_razorpay_order_id text, p_amount_paise integer)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_group public.checkout_groups%rowtype;
begin
  if p_razorpay_order_id is null or p_razorpay_order_id !~ '^order_[A-Za-z0-9]{6,40}$' then
    raise exception 'Invalid Razorpay order id' using errcode = '22023';
  end if;
  select * into v_group from public.checkout_groups where id = p_group_id and user_id = p_user_id for update;
  if not found then raise exception 'Checkout not found' using errcode = 'P0002'; end if;
  if v_group.payment_method <> 'razorpay' or v_group.payment_status not in ('pending', 'failed')
     or exists (select 1 from public.orders where checkout_group_id = p_group_id and status <> 'pending') then
    raise exception 'This checkout is not waiting for an online payment' using errcode = '22023';
  end if;
  if p_amount_paise <> v_group.total_paise then raise exception 'Payment amount does not match the checkout total' using errcode = '22023'; end if;
  if v_group.provider_order_id is not null and v_group.provider_order_id <> p_razorpay_order_id then
    return jsonb_build_object('razorpay_order_id', v_group.provider_order_id, 'reused', true);
  end if;
  update public.checkout_groups set provider_order_id = p_razorpay_order_id, updated_at = now() where id = p_group_id;
  return jsonb_build_object('razorpay_order_id', p_razorpay_order_id, 'reused', v_group.provider_order_id is not null);
end;
$function$;
revoke all on function public.attach_razorpay_group(uuid, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.attach_razorpay_group(uuid, uuid, text, integer) to service_role;

-- Applies a verified Razorpay outcome to a checkout group and every child order, in one locked step.
create or replace function private.apply_group_payment(p_group_id uuid, p_source text, p_event_id text, p_razorpay_order_id text,
  p_razorpay_payment_id text, p_amount_paise integer, p_outcome text, p_refunded_paise integer, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_group public.checkout_groups%rowtype; v_result text; v_refund integer;
begin
  select * into v_group from public.checkout_groups where id = p_group_id for update;
  perform 1 from public.orders where checkout_group_id = p_group_id order by id for update;
  if p_outcome = 'captured' then
    if p_amount_paise is distinct from v_group.total_paise then v_result := 'amount_mismatch';
    elsif v_group.payment_status in ('paid', 'partially_refunded', 'refunded') then
      v_result := case when v_group.provider_payment_id = p_razorpay_payment_id then 'already_paid' else 'duplicate_payment_refund_required' end;
    else
      update public.checkout_groups set payment_status = 'paid', provider_payment_id = p_razorpay_payment_id, raw_response = p_payload,
        paid_at = coalesce(paid_at, now()), updated_at = now() where id = p_group_id;
      update public.payments set status = 'captured', paid_at = coalesce(paid_at, now()), updated_at = now()
      where provider = 'razorpay' and order_id in (select id from public.orders where checkout_group_id = p_group_id);
      update public.orders set payment_status = 'paid', updated_at = now() where checkout_group_id = p_group_id;
      v_result := case when exists (select 1 from public.orders where checkout_group_id = p_group_id and status = 'cancelled')
                       then 'paid_after_cancellation_refund_required' else 'paid' end;
    end if;
  elsif p_outcome = 'authorized' then
    if v_group.payment_status in ('pending', 'failed') then
      update public.checkout_groups set payment_status = 'authorized', provider_payment_id = p_razorpay_payment_id, raw_response = p_payload, updated_at = now() where id = p_group_id;
      update public.payments set status = 'authorized', updated_at = now() where provider = 'razorpay' and order_id in (select id from public.orders where checkout_group_id = p_group_id);
      update public.orders set payment_status = 'authorized', updated_at = now() where checkout_group_id = p_group_id and payment_status in ('pending', 'failed');
      v_result := 'authorized';
    else v_result := 'ignored_' || v_group.payment_status; end if;
  elsif p_outcome = 'failed' then
    if v_group.payment_status in ('pending', 'authorized', 'failed') then
      update public.checkout_groups set payment_status = 'failed', raw_response = p_payload, updated_at = now() where id = p_group_id;
      update public.payments set status = 'failed', updated_at = now() where provider = 'razorpay' and status in ('created', 'authorized', 'failed')
        and order_id in (select id from public.orders where checkout_group_id = p_group_id);
      update public.orders set payment_status = 'failed', updated_at = now() where checkout_group_id = p_group_id and payment_status in ('pending', 'authorized', 'failed');
      v_result := 'failed';
    else v_result := 'ignored_' || v_group.payment_status; end if;
  else
    v_refund := greatest(coalesce(p_refunded_paise, 0), 0);
    if v_group.payment_status not in ('paid', 'partially_refunded', 'refunded') then v_result := 'ignored_not_paid';
    else
      v_result := case when v_refund >= v_group.total_paise then 'refunded' else 'partially_refunded' end;
      update public.checkout_groups set payment_status = v_result, raw_response = p_payload, updated_at = now() where id = p_group_id;
      update public.orders set payment_status = v_result, updated_at = now() where checkout_group_id = p_group_id;
      if v_result = 'refunded' then
        update public.payments set status = 'refunded', updated_at = now() where provider = 'razorpay' and order_id in (select id from public.orders where checkout_group_id = p_group_id);
      end if;
    end if;
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (null, 'checkout_payment_' || v_result, 'checkout_group', p_group_id,
          jsonb_build_object('source', p_source, 'event_id', p_event_id, 'razorpay_order_id', p_razorpay_order_id,
                             'razorpay_payment_id', p_razorpay_payment_id, 'amount_paise', p_amount_paise));
  return jsonb_build_object('group_id', p_group_id, 'result', v_result,
                            'payment_status', (select payment_status from public.checkout_groups where id = p_group_id));
end;
$function$;
revoke all on function private.apply_group_payment(uuid, text, text, text, text, integer, text, integer, jsonb) from public, anon, authenticated;

-- apply_order_payment: unchanged for single orders; a Razorpay order that belongs to a checkout group is applied to
-- the group and all of its child orders.
create or replace function public.apply_order_payment(
  p_source text, p_event_id text, p_event_type text, p_razorpay_order_id text, p_razorpay_payment_id text,
  p_amount_paise integer, p_outcome text, p_refunded_paise integer, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_pay public.payments%rowtype; v_order public.orders%rowtype; v_inserted integer; v_result text;
  v_refund_total integer; v_group_id uuid; v_group_result jsonb;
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
    select id into v_group_id from public.checkout_groups where provider_order_id = p_razorpay_order_id;
    if v_group_id is not null then
      v_group_result := private.apply_group_payment(v_group_id, p_source, p_event_id, p_razorpay_order_id, p_razorpay_payment_id,
                                                    p_amount_paise, p_outcome, p_refunded_paise, p_payload);
      if p_event_id is not null then update public.payment_webhook_events set processed = true where event_id = p_event_id; end if;
      return v_group_result;
    end if;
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

-- Unpaid online order expiry: items go back to the basket with their delivery mode; an emptied group is cancelled.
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

-- Guest basket merge: same rules as before, now per size and delivery mode.
create or replace function public.merge_guest_cart(p_merge_id text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_user uuid := auth.uid();
  v_cart_id uuid;
  v_item jsonb;
  v_variant uuid;
  v_qty numeric;
  v_mode text;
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
      v_mode := nullif(v_item ->> 'delivery_mode', '');
    exception when others then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_item ->> 'variant_id', 'reason', 'invalid'));
      continue;
    end;
    if v_variant is null or v_qty is null or v_qty <> trunc(v_qty) or v_qty < 1 or v_qty > 50 or (v_mode is not null and v_mode not in ('instant', 'advance')) then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'invalid_quantity'));
      continue;
    end if;
    if not exists (select 1 from public.product_variants pv join public.products p on p.id = pv.product_id
                   where pv.id = v_variant and pv.is_active and p.is_active) then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'not_available'));
      continue;
    end if;
    select * into v_existing from public.cart_items where cart_id = v_cart_id and variant_id = v_variant
      and delivery_mode is not distinct from v_mode for update;
    begin
      if not found then
        insert into public.cart_items (cart_id, variant_id, quantity, delivery_mode) values (v_cart_id, v_variant, v_qty, v_mode);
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
    exception when sqlstate '22023' then
      -- the delivery mode is not allowed (or Instant stock ran out) — skip, the rest of the basket still merges
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('variant_id', v_variant, 'reason', 'mode_not_available'));
    end;
  end loop;

  update public.cart_merges set lines_applied = v_applied where cart_id = v_cart_id and merge_id = p_merge_id;
  return jsonb_build_object('merged', true, 'duplicate', false, 'cart_id', v_cart_id, 'applied', v_applied,
                            'capped', v_capped, 'skipped', v_skipped);
end;
$function$;

-- 5. Advance bookings: allocate arriving stock oldest-first --------------------------------------------------------
create or replace function public.allocate_incoming_inventory(p_actor_id uuid, p_variant_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_inv public.inventory%rowtype; v_line record; v_avail numeric; v_done integer := 0; v_units numeric := 0; v_waiting integer;
begin
  if p_actor_id is null or not exists (select 1 from public.user_roles where user_id = p_actor_id and role in ('admin', 'manager')) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into v_inv from public.inventory where variant_id = p_variant_id for update; -- one allocation at a time per size
  if not found then raise exception 'No stock record for this size' using errcode = 'P0002'; end if;
  for v_line in
    select oi.id, oi.order_id, oi.quantity from public.order_items oi join public.orders o on o.id = oi.order_id
    where oi.variant_id = p_variant_id and oi.fulfilment_status = 'awaiting_procurement' and o.status not in ('cancelled', 'refunded', 'delivered')
    order by o.placed_at, o.id, oi.id
    for update of oi
  loop
    select quantity_on_hand - quantity_reserved into v_avail from public.inventory where variant_id = p_variant_id;
    exit when v_avail < v_line.quantity; -- strict first-in, first-out: never skip an older booking
    update public.inventory set quantity_reserved = quantity_reserved + v_line.quantity, updated_at = now() where variant_id = p_variant_id;
    insert into public.inventory_reservations (order_id, variant_id, quantity) values (v_line.order_id, p_variant_id, v_line.quantity)
    on conflict (order_id, variant_id) do update set quantity = public.inventory_reservations.quantity + excluded.quantity, status = 'held', closed_at = null;
    insert into public.inventory_transactions (variant_id, transaction_type, quantity_delta, reference_type, reference_id, notes, created_by)
    values (p_variant_id, 'reservation', v_line.quantity, 'order', v_line.order_id, 'Allocated to advance booking', p_actor_id);
    update public.order_items set fulfilment_status = 'allocated' where id = v_line.id;
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor_id, 'booking_allocated', 'order', v_line.order_id, jsonb_build_object('variant_id', p_variant_id, 'quantity', v_line.quantity, 'order_item_id', v_line.id));
    v_done := v_done + 1; v_units := v_units + v_line.quantity;
  end loop;
  select count(*) into v_waiting from public.order_items oi join public.orders o on o.id = oi.order_id
  where oi.variant_id = p_variant_id and oi.fulfilment_status = 'awaiting_procurement' and o.status not in ('cancelled', 'refunded', 'delivered');
  return jsonb_build_object('allocated_lines', v_done, 'allocated_quantity', v_units, 'still_waiting', v_waiting);
end;
$function$;
revoke all on function public.allocate_incoming_inventory(uuid, uuid) from public, anon, authenticated;
grant execute on function public.allocate_incoming_inventory(uuid, uuid) to service_role;

-- 6. Delivery slots with remaining capacity for a zone and date ------------------------------------------------------
create or replace function public.get_available_delivery_slots(p_zone_id uuid, p_date date, p_delivery_type text)
returns table (slot_id uuid, label text, starts_at time, ends_at time, remaining integer)
language sql stable security definer set search_path to '' as $$
  select s.id, s.label, s.starts_at, s.ends_at,
         greatest(0, s.max_orders - (select count(*) from public.orders o where o.delivery_slot_id = s.id and o.delivery_date = p_date and o.status not in ('cancelled','refunded')))::integer
  from public.delivery_slots s
  where s.is_active and (s.zone_id is null or s.zone_id = p_zone_id) and p_delivery_type in ('same_day','advance')
    and not (p_date = (now() at time zone 'Asia/Kolkata')::date and s.ends_at <= (now() at time zone 'Asia/Kolkata')::time)
  order by s.starts_at;
$$;
revoke all on function public.get_available_delivery_slots(uuid, date, text) from public;
grant execute on function public.get_available_delivery_slots(uuid, date, text) to anon, authenticated;
