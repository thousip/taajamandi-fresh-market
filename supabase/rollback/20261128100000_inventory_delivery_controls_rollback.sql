-- Rollback for 20261128100000_inventory_delivery_controls.sql. Refuses while any reservation is still held (stock would
-- be left reserved) or while any switch differs from its default, so no admin setting is silently lost.
-- Never deletes orders, order lines, inventory or audit rows. create_order_from_cart_v3 and set_cart_free_offer are restored
-- below to their 20261121150000_free_offers.sql versions (before the columns they no longer use are dropped).
do $$ begin
  if exists (select 1 from public.inventory_reservations where status = 'held') then
    raise exception 'Rollback refused: stock is still reserved for open orders';
  end if;
  if exists (select 1 from public.products where not instant_delivery_enabled or not next_day_delivery_enabled or not bargain_enabled)
     or exists (select 1 from public.product_variants where track_stock)
     or exists (select 1 from public.inventory where low_stock_threshold <> 0)
     or exists (select 1 from public.free_offers where starts_at is not null or ends_at is not null or cod_allowed) then
    raise exception 'Rollback refused: some switches are not at their defaults; reset them first';
  end if;
end $$;
drop trigger if exists order_items_reserve_stock on public.order_items;
drop trigger if exists order_items_delivery_mode on public.order_items;
drop trigger if exists orders_close_reservations on public.orders;
drop trigger if exists products_controls_audit on public.products;
drop trigger if exists variants_controls_audit on public.product_variants;
drop trigger if exists inventory_controls_audit on public.inventory;
drop trigger if exists bargain_requests_allowed on public.bargain_requests;
drop function if exists private.order_item_reserves_stock();
drop function if exists private.order_item_delivery_mode_allowed();
drop function if exists private.order_status_closes_reservations();
drop function if exists private.audit_control_change();
drop function if exists private.bargain_request_allowed();
drop function if exists public.catalogue_stock();
drop function if exists public.admin_assign_delivery_batch(uuid, uuid, uuid[], boolean);
drop function if exists public.admin_rider_workload();
drop table if exists public.inventory_reservations;
-- restored from 20261121150000_free_offers.sql
create or replace function public.set_cart_free_offer(p_offer_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_user uuid := auth.uid(); v_offer record;
begin
  if v_user is null then raise exception 'Sign in to choose a free item' using errcode = '42501'; end if;
  if p_offer_id is not null then
    select o.id, o.title, o.quantity, pv.name size, p.name product into v_offer
    from public.free_offers o join public.product_variants pv on pv.id = o.variant_id join public.products p on p.id = pv.product_id
    where o.id = p_offer_id and o.is_enabled and pv.is_active and pv.is_available and p.is_active;
    if not found then raise exception 'This free item is no longer available' using errcode = '22023'; end if;
  end if;
  insert into public.carts (user_id) values (v_user) on conflict (user_id) do nothing;
  update public.carts set free_offer_id = p_offer_id, updated_at = now() where user_id = v_user;
  if p_offer_id is null then return jsonb_build_object('free_offer_id', null); end if;
  return jsonb_build_object('free_offer_id', v_offer.id, 'title', v_offer.title, 'product', v_offer.product, 'size', v_offer.size, 'quantity', v_offer.quantity);
end;
$function$;
revoke all on function public.set_cart_free_offer(uuid) from public, anon;
grant execute on function public.set_cart_free_offer(uuid) to authenticated;

-- Checkout: create_order_from_cart_v3 as in 20261121120000_coupons.sql, plus the chosen free offer
-- (validated first; Cash on Delivery refused while one is chosen; added as one Rs 0 line before the return).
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
    if p_payment_method <> 'razorpay' then
      raise exception 'Cash on Delivery is not available with a free item. Remove the free item or pay online.' using errcode = '22023';
    end if;
    select o.id, o.quantity, pv.id variant_id, pv.name variant_name, pv.sku, p.name product_name into v_fo
    from public.free_offers o join public.product_variants pv on pv.id = o.variant_id join public.products p on p.id = pv.product_id
    where o.id = v_free_offer_id and o.is_enabled and pv.is_active and pv.is_available and p.is_active
    for share of o;
    if not found then
      raise exception 'The free item you chose is no longer available. Remove it or choose another to continue.' using errcode = '22023';
    end if;
  end if;
  if v_code <> '' then
    -- Lock first: concurrent checkouts with the same coupon run one at a time, so limits cannot be exceeded.
    select * into c from public.coupons where code = v_code for update;
    if not found then raise exception 'This coupon code is not valid.' using errcode = '22023'; end if;
  end if;
  v_result := public.create_order_from_cart(p_user_id, p_address_id, p_delivery_zone_id, p_delivery_slot_id,
                                            p_payment_method, p_customer_note, p_requested_delivery_date, p_delivery_type);
  if v_code <> '' then
    select * into v_order from public.orders where id = (v_result ->> 'order_id')::uuid for update;
    -- Eligible value = regular-price lines only (₹1-deal units and free gifts are never discounted again).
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

drop policy if exists "public read enabled free offers" on public.free_offers;
create policy "public read enabled free offers" on public.free_offers for select to anon, authenticated using (is_enabled);
alter table public.free_offers drop constraint if exists free_offers_window_check;
alter table public.free_offers drop column if exists starts_at, drop column if exists ends_at, drop column if exists cod_allowed;
alter table public.inventory drop constraint if exists inventory_low_stock_threshold_check;
alter table public.inventory drop column if exists low_stock_threshold;
alter table public.product_variants drop column if exists track_stock;
alter table public.products drop column if exists instant_delivery_enabled, drop column if exists next_day_delivery_enabled, drop column if exists bargain_enabled;
delete from public.store_settings where key = 'bargain_enabled' and value = '{"value": true}'::jsonb;
