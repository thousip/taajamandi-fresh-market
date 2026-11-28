-- Overnight 28 Nov 2026: inventory and delivery controls, bargain switches, rider batch / self-pickup assignment,
-- offer dates and COD eligibility. QA first; production only with the owner's approval.
-- Backward compatible: every new switch defaults to today's behaviour (delivery modes on, bargain on, stock NOT
-- tracked, offers without dates, offers online-only), so applying this changes nothing until an admin turns a switch.
-- Rollback: supabase/rollback/20261128100000_inventory_delivery_controls_rollback.sql
--
-- Delivery modes map onto the existing order types: "instant" = same_day, "next-day" = advance (scheduled).
-- They are independent: turning one off never changes the other.

-- 1. Switches ------------------------------------------------------------------------------------------------------
alter table public.products
  add column if not exists instant_delivery_enabled boolean not null default true,
  add column if not exists next_day_delivery_enabled boolean not null default true,
  add column if not exists bargain_enabled boolean not null default true;

-- Stock is enforced only for sizes the store marks as tracked (most produce is supplier-fulfilled next day).
alter table public.product_variants add column if not exists track_stock boolean not null default false;
alter table public.inventory add column if not exists low_stock_threshold numeric not null default 0;
do $$ begin
  alter table public.inventory add constraint inventory_low_stock_threshold_check check (low_stock_threshold >= 0);
exception when duplicate_object then null; end $$;

-- 2. Reservations (one row per order and size; released or consumed exactly once) ------------------------------------
create table if not exists public.inventory_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  variant_id uuid not null references public.product_variants(id),
  quantity numeric not null check (quantity > 0),
  status text not null default 'held' check (status in ('held','released','consumed')),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (order_id, variant_id)
);
alter table public.inventory_reservations enable row level security;
drop policy if exists "admin read reservations" on public.inventory_reservations;
create policy "admin read reservations" on public.inventory_reservations for select to authenticated
  using ((select private.has_any_role(array['admin','manager','inventory_staff'])));
revoke insert, update, delete on public.inventory_reservations from anon, authenticated;
create index if not exists inventory_reservations_variant_held on public.inventory_reservations (variant_id) where status = 'held';

-- Tracked sizes: atomic conditional reservation inside the checkout transaction (the UPDATE takes the inventory row
-- lock and re-checks availability, so concurrent checkouts cannot oversell).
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
revoke all on function private.order_item_reserves_stock() from public, anon, authenticated;
drop trigger if exists order_items_reserve_stock on public.order_items;
create trigger order_items_reserve_stock before insert on public.order_items
  for each row execute function private.order_item_reserves_stock();

-- Delivery mode per product, checked at COMMIT (deferred): the 8-argument checkout sets the order's delivery type after
-- inserting its lines, so only the final type is checked. A refusal rolls back the whole order.
create or replace function private.order_item_delivery_mode_allowed()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_type text; v_p record;
begin
  if new.variant_id is null then return null; end if;
  select o.delivery_type into v_type from public.orders o where o.id = new.order_id;
  select p.name, p.instant_delivery_enabled, p.next_day_delivery_enabled into v_p
  from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = new.variant_id;
  if v_type = 'same_day' and not v_p.instant_delivery_enabled then
    raise exception '% is not available for instant (same-day) delivery. Choose next-day delivery or remove it from your basket.', v_p.name using errcode = '22023';
  end if;
  if v_type = 'advance' and not v_p.next_day_delivery_enabled then
    raise exception '% is not available for next-day delivery. Choose instant delivery or remove it from your basket.', v_p.name using errcode = '22023';
  end if;
  return null;
end $$;
revoke all on function private.order_item_delivery_mode_allowed() from public, anon, authenticated;
drop trigger if exists order_items_delivery_mode on public.order_items;
create constraint trigger order_items_delivery_mode after insert on public.order_items
  deferrable initially deferred for each row execute function private.order_item_delivery_mode_allowed();

-- Cancel/refund releases held reservations once; delivery consumes them (private.complete_order_delivery already
-- deducts on-hand and reserved stock). admin_update_order_status releases reserved stock itself before the status
-- change and logs a 'release' row; in that case only the reservation row is closed, so stock is never released twice.
create or replace function private.order_status_closes_reservations()
returns trigger language plpgsql security definer set search_path to '' as $$
declare r record;
begin
  if new.status = old.status then return new; end if;
  if new.status in ('cancelled','refunded') then
    for r in select * from public.inventory_reservations where order_id = new.id and status = 'held' order by variant_id for update loop
      if not exists (select 1 from public.inventory_transactions t where t.reference_type = 'order' and t.reference_id = new.id
                     and t.variant_id = r.variant_id and t.transaction_type = 'release') then
        update public.inventory set quantity_reserved = greatest(0, quantity_reserved - r.quantity), updated_at = now()
        where variant_id = r.variant_id;
        insert into public.inventory_transactions (variant_id, transaction_type, quantity_delta, reference_type, reference_id, notes)
        values (r.variant_id, 'release', r.quantity, 'order', new.id, 'Reservation released: order ' || new.status);
      end if;
      update public.inventory_reservations set status = 'released', closed_at = now() where id = r.id;
    end loop;
  elsif new.status = 'delivered' then
    update public.inventory_reservations set status = 'consumed', closed_at = now() where order_id = new.id and status = 'held';
  end if;
  return new;
end $$;
revoke all on function private.order_status_closes_reservations() from public, anon, authenticated;
drop trigger if exists orders_close_reservations on public.orders;
create trigger orders_close_reservations after update of status on public.orders
  for each row execute function private.order_status_closes_reservations();

-- 3. What customers may see: per size, whether stock is tracked, what is left and whether it is low ------------------
create or replace function public.catalogue_stock()
returns table (variant_id uuid, track_stock boolean, available numeric, low_stock boolean)
language sql stable security definer set search_path to '' as $$
  select pv.id, pv.track_stock,
         case when pv.track_stock then greatest(0, coalesce(i.quantity_on_hand - i.quantity_reserved, 0)) end,
         pv.track_stock and i.low_stock_threshold > 0 and coalesce(i.quantity_on_hand - i.quantity_reserved, 0) <= i.low_stock_threshold
  from public.product_variants pv join public.products p on p.id = pv.product_id
  left join public.inventory i on i.variant_id = pv.id
  where pv.is_active and p.is_active;
$$;
revoke all on function public.catalogue_stock() from public;
grant execute on function public.catalogue_stock() to anon, authenticated;

-- Audit trail for the switches (admins change them directly under the existing admin policies).
create or replace function private.audit_control_change()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_old jsonb := to_jsonb(old); v_new jsonb := to_jsonb(new); v_keys text[]; v_diff jsonb := '{}'::jsonb; k text;
begin
  v_keys := case tg_table_name
    when 'products' then array['instant_delivery_enabled','next_day_delivery_enabled','bargain_enabled']
    when 'product_variants' then array['track_stock']
    when 'inventory' then array['low_stock_threshold']
    else array[]::text[] end;
  foreach k in array v_keys loop
    if v_old -> k is distinct from v_new -> k then v_diff := v_diff || jsonb_build_object(k, jsonb_build_object('from', v_old -> k, 'to', v_new -> k)); end if;
  end loop;
  if v_diff <> '{}'::jsonb then
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (auth.uid(), 'control_changed', tg_table_name, coalesce((v_new ->> 'id')::uuid, (v_new ->> 'variant_id')::uuid), v_diff);
  end if;
  return new;
end $$;
revoke all on function private.audit_control_change() from public, anon, authenticated;
drop trigger if exists products_controls_audit on public.products;
create trigger products_controls_audit after update on public.products for each row execute function private.audit_control_change();
drop trigger if exists variants_controls_audit on public.product_variants;
create trigger variants_controls_audit after update on public.product_variants for each row execute function private.audit_control_change();
drop trigger if exists inventory_controls_audit on public.inventory;
create trigger inventory_controls_audit after update on public.inventory for each row execute function private.audit_control_change();

-- 4. Bargain switches: global (store_settings 'bargain_enabled', missing = on) and per product -------------------------
insert into public.store_settings (key, value, is_public) values ('bargain_enabled', '{"value": true}'::jsonb, true)
on conflict (key) do nothing;
create or replace function private.bargain_request_allowed()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_global boolean; v_product boolean;
begin
  select coalesce((value ->> 'value')::boolean, true) into v_global from public.store_settings where key = 'bargain_enabled';
  if v_global is false then raise exception 'Bargaining is paused right now. Please try again later.' using errcode = '22023'; end if;
  select p.bargain_enabled into v_product from public.product_variants pv join public.products p on p.id = pv.product_id where pv.id = new.variant_id;
  if v_product is false then raise exception 'Bargaining is not available for this product.' using errcode = '22023'; end if;
  return new;
end $$;
revoke all on function private.bargain_request_allowed() from public, anon, authenticated;
drop trigger if exists bargain_requests_allowed on public.bargain_requests;
create trigger bargain_requests_allowed before insert on public.bargain_requests for each row execute function private.bargain_request_allowed();

-- 5. Rider batch assignment (max 20) and admin self-pickup (max 10, to the admin's own delivery profile) --------------
create or replace function public.admin_assign_delivery_batch(p_actor_id uuid, p_delivery_staff_id uuid, p_order_ids uuid[], p_self_pickup boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_staff public.delivery_staff%rowtype; v_max integer := case when p_self_pickup then 10 else 20 end;
  v_n integer := coalesce(array_length(p_order_ids, 1), 0); o record; v_batch uuid := gen_random_uuid(); v_done uuid[] := '{}';
begin
  if p_actor_id is null or not exists (select 1 from public.user_roles where user_id = p_actor_id and role in ('admin','manager')) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_n = 0 or v_n > v_max then raise exception 'Choose between 1 and % orders', v_max using errcode = '22023'; end if;
  if (select count(distinct x) from unnest(p_order_ids) x) <> v_n then raise exception 'An order was selected twice' using errcode = '22023'; end if;
  select * into v_staff from public.delivery_staff where id = p_delivery_staff_id for share;
  if not found or not v_staff.is_active then raise exception 'Delivery staff member is not active' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id = v_staff.user_id and role = 'delivery_staff') then
    raise exception 'Account is not registered as delivery staff' using errcode = '22023';
  end if;
  if p_self_pickup and v_staff.user_id <> p_actor_id then raise exception 'Self-pickup must use your own delivery profile' using errcode = '22023'; end if;
  for o in select ord.id, ord.order_number, ord.status, da.status as a_status
           from public.orders ord left join public.delivery_assignments da on da.order_id = ord.id
           where ord.id = any(p_order_ids) order by ord.id for update of ord loop
    if o.status <> 'packed' then raise exception 'Order % is %, not packed; only packed orders can be assigned', o.order_number, o.status using errcode = '22023'; end if;
    if o.a_status in ('assigned','accepted','picked_up') then raise exception 'Order % is already assigned', o.order_number using errcode = '22023'; end if;
    insert into public.delivery_assignments (order_id, delivery_staff_id, assigned_by, status, assigned_at, accepted_at, picked_up_at, delivered_at, delivery_note)
    values (o.id, p_delivery_staff_id, p_actor_id, case when p_self_pickup then 'accepted' else 'assigned' end, now(),
            case when p_self_pickup then now() end, null, null, null)
    on conflict (order_id) do update set delivery_staff_id = excluded.delivery_staff_id, assigned_by = excluded.assigned_by,
      status = excluded.status, assigned_at = excluded.assigned_at, accepted_at = excluded.accepted_at,
      picked_up_at = null, delivered_at = null, delivery_note = null, updated_at = now();
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (p_actor_id, case when p_self_pickup then 'self_pickup_assigned' else 'delivery_assigned' end, 'order', o.id,
            jsonb_build_object('delivery_staff_id', p_delivery_staff_id, 'batch_id', v_batch, 'batch_size', v_n));
    v_done := v_done || o.id;
  end loop;
  if coalesce(array_length(v_done, 1), 0) <> v_n then raise exception 'One or more orders were not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('batch_id', v_batch, 'assigned', v_n, 'self_pickup', p_self_pickup);
end $$;
revoke all on function public.admin_assign_delivery_batch(uuid, uuid, uuid[], boolean) from public, anon, authenticated;
grant execute on function public.admin_assign_delivery_batch(uuid, uuid, uuid[], boolean) to service_role;

-- Active workload per rider, for admins/managers only.
create or replace function public.admin_rider_workload()
returns table (delivery_staff_id uuid, display_name text, is_available boolean, assigned integer, accepted integer, picked_up integer)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not private.has_any_role(array['admin','manager']) then raise exception 'Not authorized' using errcode = '42501'; end if;
  return query
  select ds.id, ds.display_name, ds.is_available,
         count(*) filter (where da.status = 'assigned')::integer, count(*) filter (where da.status = 'accepted')::integer,
         count(*) filter (where da.status = 'picked_up')::integer
  from public.delivery_staff ds left join public.delivery_assignments da on da.delivery_staff_id = ds.id
  where ds.is_active group by ds.id, ds.display_name, ds.is_available order by ds.display_name;
end $$;
revoke all on function public.admin_rider_workload() from public, anon;
grant execute on function public.admin_rider_workload() to authenticated;

-- 6. Offers: optional start/end dates and an explicit COD switch (default: online payment only, as today) -------------
alter table public.free_offers
  add column if not exists starts_at timestamptz,
  add column if not exists ends_at timestamptz,
  add column if not exists cod_allowed boolean not null default false;
do $$ begin
  alter table public.free_offers add constraint free_offers_window_check check (starts_at is null or ends_at is null or ends_at > starts_at);
exception when duplicate_object then null; end $$;
drop policy if exists "public read enabled free offers" on public.free_offers;
create policy "public read enabled free offers" on public.free_offers for select to anon, authenticated
  using (is_enabled and (starts_at is null or now() >= starts_at) and (ends_at is null or now() < ends_at));

create or replace function public.set_cart_free_offer(p_offer_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_user uuid := auth.uid(); v_offer record;
begin
  if v_user is null then raise exception 'Sign in to choose a free item' using errcode = '42501'; end if;
  if p_offer_id is not null then
    select o.id, o.title, o.quantity, o.cod_allowed, pv.name size, p.name product into v_offer
    from public.free_offers o join public.product_variants pv on pv.id = o.variant_id join public.products p on p.id = pv.product_id
    where o.id = p_offer_id and o.is_enabled and (o.starts_at is null or now() >= o.starts_at) and (o.ends_at is null or now() < o.ends_at)
      and pv.is_active and pv.is_available and p.is_active;
    if not found then raise exception 'This free item is no longer available' using errcode = '22023'; end if;
  end if;
  insert into public.carts (user_id) values (v_user) on conflict (user_id) do nothing;
  update public.carts set free_offer_id = p_offer_id, updated_at = now() where user_id = v_user;
  if p_offer_id is null then return jsonb_build_object('free_offer_id', null); end if;
  return jsonb_build_object('free_offer_id', v_offer.id, 'title', v_offer.title, 'product', v_offer.product, 'size', v_offer.size,
                            'quantity', v_offer.quantity, 'cod_allowed', v_offer.cod_allowed);
end;
$function$;
revoke all on function public.set_cart_free_offer(uuid) from public, anon;
grant execute on function public.set_cart_free_offer(uuid) to authenticated;

-- Checkout v3 as in 20261121150000_free_offers.sql; only the free-offer check changed (dates, and COD allowed when the
-- offer says so).
create or replace function public.create_order_from_cart_v3(
  p_user_id uuid, p_address_id uuid, p_delivery_zone_id uuid, p_delivery_slot_id uuid, p_payment_method text,
  p_customer_note text, p_requested_delivery_date date, p_delivery_type text, p_expected_total_paise integer,
  p_coupon_code text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_result jsonb; v_code text := upper(btrim(coalesce(p_coupon_code, ''))); c public.coupons%rowtype;
  v_order public.orders%rowtype; v_eligible integer; v_offer boolean; r record; v_goods integer;
  v_free_offer_id uuid; v_fo record;
begin
  select ca.free_offer_id into v_free_offer_id from public.carts ca where ca.user_id = p_user_id for update;
  if v_free_offer_id is not null then
    select o.id, o.quantity, o.cod_allowed, pv.id variant_id, pv.name variant_name, pv.sku, p.name product_name into v_fo
    from public.free_offers o join public.product_variants pv on pv.id = o.variant_id join public.products p on p.id = pv.product_id
    where o.id = v_free_offer_id and o.is_enabled and (o.starts_at is null or now() >= o.starts_at) and (o.ends_at is null or now() < o.ends_at)
      and pv.is_active and pv.is_available and p.is_active
    for share of o;
    if not found then
      raise exception 'The free item you chose is no longer available. Remove it or choose another to continue.' using errcode = '22023';
    end if;
    if p_payment_method <> 'razorpay' and not v_fo.cod_allowed then
      raise exception 'Cash on Delivery is not available with a free item. Remove the free item or pay online.' using errcode = '22023';
    end if;
  end if;
  if v_code <> '' then
    select * into c from public.coupons where code = v_code for update;
    if not found then raise exception 'This coupon code is not valid.' using errcode = '22023'; end if;
  end if;
  v_result := public.create_order_from_cart(p_user_id, p_address_id, p_delivery_zone_id, p_delivery_slot_id,
                                            p_payment_method, p_customer_note, p_requested_delivery_date, p_delivery_type);
  if v_code <> '' then
    select * into v_order from public.orders where id = (v_result ->> 'order_id')::uuid for update;
    select coalesce(sum(oi.line_total_paise) filter (where
             (c.eligible_product_ids is null or p.id = any(c.eligible_product_ids)) and
             (c.eligible_category_ids is null or p.category_id = any(c.eligible_category_ids))), 0)
      into v_eligible
    from public.order_items oi left join public.product_variants pv on pv.id = oi.variant_id
    left join public.products p on p.id = pv.product_id
    where oi.order_id = v_order.id and oi.promo_type is null;
    v_offer := exists (select 1 from public.order_items where order_id = v_order.id and promo_type = 'deal');
    v_goods := v_order.subtotal_paise - v_order.discount_paise;
    select * into r from private.coupon_evaluate(c, p_user_id, v_goods, v_eligible, v_offer, v_order.id);
    if r.reason is not null then raise exception 'Coupon %: %', v_code, r.reason using errcode = '22023'; end if;
    update public.orders set discount_paise = discount_paise + r.discount, total_paise = total_paise - r.discount,
      coupon_code = v_code, updated_at = now() where id = v_order.id;
    update public.payments set amount_paise = amount_paise - r.discount, updated_at = now() where order_id = v_order.id;
    insert into public.coupon_redemptions (coupon_id, user_id, order_id, discount_paise) values (c.id, p_user_id, v_order.id, r.discount);
    v_result := v_result || jsonb_build_object('coupon_code', v_code, 'coupon_discount_paise', r.discount,
      'discount_paise', coalesce((v_result ->> 'discount_paise')::integer, 0) + r.discount,
      'total_paise', (v_result ->> 'total_paise')::integer - r.discount);
  end if;
  if p_expected_total_paise is not null and (v_result ->> 'total_paise')::integer <> p_expected_total_paise then
    raise exception 'Prices or offers changed while you were checking out: the total is now Rs %. Please review your basket and try again.',
      to_char((v_result ->> 'total_paise')::numeric / 100, 'FM999999990.00') using errcode = '22023';
  end if;
  if v_free_offer_id is not null then
    insert into public.order_items (order_id, variant_id, product_name, variant_name, sku, quantity, unit_price_paise,
                                    line_total_paise, promo_type, promo_id)
    values ((v_result ->> 'order_id')::uuid, v_fo.variant_id, v_fo.product_name, v_fo.variant_name, v_fo.sku,
            v_fo.quantity, 0, 0, 'free_item', v_fo.id);
    update public.carts set free_offer_id = null, updated_at = now() where user_id = p_user_id;
    v_result := v_result || jsonb_build_object('free_offer', jsonb_build_object('id', v_fo.id, 'product', v_fo.product_name,
      'size', v_fo.variant_name, 'quantity', v_fo.quantity));
  end if;
  return v_result;
end;
$function$;
revoke all on function public.create_order_from_cart_v3(uuid, uuid, uuid, uuid, text, text, date, text, integer, text) from public, anon, authenticated;
grant execute on function public.create_order_from_cart_v3(uuid, uuid, uuid, uuid, text, text, date, text, integer, text) to service_role;
