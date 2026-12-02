-- 3 Dec 2026: Super Admin and Zone Admin.
--
-- Super Admin = the existing `admin` role (unchanged). `manager` keeps its existing store-wide powers.
-- Zone Admin = an account listed in public.zone_admins for one delivery zone. The primary key on zone_id means a
-- zone can have at most ONE Zone Admin (enforced by the database, not the website). No user_roles change is needed,
-- and this migration assigns nobody: a Super Admin assigns Zone Admins through admin-ops.
--
-- A Zone Admin can, for their own zone only:
--   * read orders and order lines (RLS);
--   * move those orders through their status (admin_update_order_status checks the zone; paid orders can only be
--     cancelled by a Super Admin or manager because a refund is needed);
--   * read their zone and read, add and edit its delivery slots (RLS; no delete, slots are switched off instead);
--   * submit a price change for approval (stock and prices are store-wide, so a Zone Admin never edits them).
-- A Zone Admin never sees another zone's orders, customers' profiles, payments, stock adjustments, settings or staff.
-- Only a Super Admin (`admin`) assigns or removes Zone Admins and approves price changes; every change is audited.

create table if not exists public.zone_admins (
  zone_id uuid primary key references public.delivery_zones(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now()
);
create index if not exists zone_admins_user_id_idx on public.zone_admins(user_id);
alter table public.zone_admins enable row level security;
revoke insert, update, delete on public.zone_admins from anon, authenticated;
drop policy if exists "zone admins read own assignment" on public.zone_admins;
create policy "zone admins read own assignment" on public.zone_admins for select to authenticated
  using (user_id = (select auth.uid()) or (select private.has_any_role(array['admin','manager'])));

create table if not exists public.zone_price_change_requests (
  id uuid primary key default gen_random_uuid(),
  zone_id uuid not null references public.delivery_zones(id) on delete cascade,
  variant_id uuid not null references public.product_variants(id) on delete cascade,
  current_price_paise integer not null check (current_price_paise >= 0),
  proposed_price_paise integer not null check (proposed_price_paise > 0 and proposed_price_paise <= 10000000),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null references auth.users(id) on delete cascade,
  decided_by uuid references auth.users(id) on delete set null,
  decision_note text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists zone_price_change_requests_zone_idx on public.zone_price_change_requests(zone_id, status);
create index if not exists zone_price_change_requests_variant_idx on public.zone_price_change_requests(variant_id);
create index if not exists zone_price_change_requests_requested_by_idx on public.zone_price_change_requests(requested_by);
create unique index if not exists zone_price_change_one_pending
  on public.zone_price_change_requests(zone_id, variant_id) where status = 'pending';
alter table public.zone_price_change_requests enable row level security;
revoke insert, update, delete on public.zone_price_change_requests from anon, authenticated;
-- Signed-in users may only read (through RLS); anon gets nothing.
revoke truncate, trigger, references on public.zone_admins, public.zone_price_change_requests from anon, authenticated;
revoke select on public.zone_admins, public.zone_price_change_requests from anon;

-- True when the signed-in user is the Zone Admin of p_zone_id. Used by RLS.
create or replace function private.is_zone_admin(p_zone_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_zone_id is not null and exists (
    select 1 from public.zone_admins za where za.zone_id = p_zone_id and za.user_id = (select auth.uid()));
$$;
revoke all on function private.is_zone_admin(uuid) from public, anon;
grant execute on function private.is_zone_admin(uuid) to authenticated, service_role;

drop policy if exists "zone price requests read" on public.zone_price_change_requests;
create policy "zone price requests read" on public.zone_price_change_requests for select to authenticated
  using ((select private.has_any_role(array['admin','manager'])) or (select private.is_zone_admin(zone_id)));

-- Additive read access for the Zone Admin's own zone (existing policies are unchanged).
drop policy if exists "zone admin read zone orders" on public.orders;
create policy "zone admin read zone orders" on public.orders for select to authenticated
  using ((select private.is_zone_admin(delivery_zone_id)));
drop policy if exists "zone admin read zone order items" on public.order_items;
create policy "zone admin read zone order items" on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_items.order_id and (select private.is_zone_admin(o.delivery_zone_id))));
drop policy if exists "zone admin read own zone" on public.delivery_zones;
create policy "zone admin read own zone" on public.delivery_zones for select to authenticated
  using ((select private.is_zone_admin(id)));
drop policy if exists "zone admin read zone slots" on public.delivery_slots;
create policy "zone admin read zone slots" on public.delivery_slots for select to authenticated
  using ((select private.is_zone_admin(zone_id)));
drop policy if exists "zone admin add zone slots" on public.delivery_slots;
create policy "zone admin add zone slots" on public.delivery_slots for insert to authenticated
  with check ((select private.is_zone_admin(zone_id)));
drop policy if exists "zone admin edit zone slots" on public.delivery_slots;
create policy "zone admin edit zone slots" on public.delivery_slots for update to authenticated
  using ((select private.is_zone_admin(zone_id))) with check ((select private.is_zone_admin(zone_id)));

-- Assign / remove (Super Admin only, server-side only, audited).
create or replace function public.admin_assign_zone_admin(p_actor_id uuid, p_zone_id uuid, p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_current uuid;
begin
  if p_actor_id is null or p_zone_id is null or p_user_id is null then
    raise exception 'Choose a zone and an account' using errcode = '22023';
  end if;
  if not exists (select 1 from public.user_roles where user_id = p_actor_id and role = 'admin') then
    raise exception 'Only a Super Admin can assign Zone Admins' using errcode = '42501';
  end if;
  if not exists (select 1 from public.delivery_zones where id = p_zone_id) then
    raise exception 'Zone not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  select user_id into v_current from public.zone_admins where zone_id = p_zone_id for update;
  if v_current = p_user_id then
    return jsonb_build_object('zone_id', p_zone_id, 'user_id', p_user_id, 'assigned', false, 'unchanged', true);
  end if;
  if v_current is not null then
    raise exception 'This zone already has a Zone Admin. Remove them first.' using errcode = '22023';
  end if;
  insert into public.zone_admins(zone_id, user_id, assigned_by) values (p_zone_id, p_user_id, p_actor_id);
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, 'zone_admin_assigned', 'delivery_zone', p_zone_id, jsonb_build_object('user_id', p_user_id));
  return jsonb_build_object('zone_id', p_zone_id, 'user_id', p_user_id, 'assigned', true);
end;
$$;

create or replace function public.admin_remove_zone_admin(p_actor_id uuid, p_zone_id uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  if p_actor_id is null or p_zone_id is null then raise exception 'Choose a zone' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id = p_actor_id and role = 'admin') then
    raise exception 'Only a Super Admin can remove Zone Admins' using errcode = '42501';
  end if;
  delete from public.zone_admins where zone_id = p_zone_id returning user_id into v_user;
  if v_user is null then raise exception 'This zone has no Zone Admin' using errcode = 'P0002'; end if;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, 'zone_admin_removed', 'delivery_zone', p_zone_id,
          jsonb_build_object('user_id', v_user, 'reason', left(coalesce(p_reason, ''), 500)));
  return jsonb_build_object('zone_id', p_zone_id, 'user_id', v_user, 'removed', true);
end;
$$;

-- Price changes: a Zone Admin submits; a Super Admin approves or rejects. Prices are store-wide, so an approved
-- change applies to every zone. Approval is refused if the price changed after the request was made.
create or replace function public.zone_submit_price_change(p_actor_id uuid, p_zone_id uuid, p_variant_id uuid,
  p_new_price_paise integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_price integer; v_id uuid;
begin
  if p_actor_id is null or p_zone_id is null or p_variant_id is null or p_new_price_paise is null
     or p_new_price_paise <= 0 or p_new_price_paise > 10000000 then
    raise exception 'Enter a valid new price' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason for the price change' using errcode = '22023'; end if;
  if not exists (select 1 from public.zone_admins where zone_id = p_zone_id and user_id = p_actor_id) then
    raise exception 'Only this zone''s Zone Admin can request a price change' using errcode = '42501';
  end if;
  select price_paise into v_price from public.product_variants where id = p_variant_id;
  if not found then raise exception 'Size not found' using errcode = 'P0002'; end if;
  if v_price = p_new_price_paise then raise exception 'That is already the price' using errcode = '22023'; end if;
  if exists (select 1 from public.zone_price_change_requests where zone_id = p_zone_id and variant_id = p_variant_id and status = 'pending') then
    raise exception 'A price change for this size is already waiting for approval' using errcode = '22023';
  end if;
  insert into public.zone_price_change_requests(zone_id, variant_id, current_price_paise, proposed_price_paise, reason, requested_by)
  values (p_zone_id, p_variant_id, v_price, p_new_price_paise, left(btrim(p_reason), 500), p_actor_id) returning id into v_id;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, 'price_change_requested', 'product_variant', p_variant_id,
          jsonb_build_object('request_id', v_id, 'zone_id', p_zone_id, 'from', v_price, 'to', p_new_price_paise));
  return jsonb_build_object('request_id', v_id, 'status', 'pending');
end;
$$;

create or replace function public.admin_decide_price_change(p_actor_id uuid, p_request_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_req public.zone_price_change_requests%rowtype; v_price integer;
begin
  if p_actor_id is null or p_request_id is null or p_approve is null then raise exception 'Invalid decision' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id = p_actor_id and role = 'admin') then
    raise exception 'Only a Super Admin can approve price changes' using errcode = '42501';
  end if;
  select * into v_req from public.zone_price_change_requests where id = p_request_id for update;
  if not found then raise exception 'Request not found' using errcode = 'P0002'; end if;
  if v_req.status <> 'pending' then raise exception 'This request was already decided' using errcode = '22023'; end if;
  if p_approve then
    select price_paise into v_price from public.product_variants where id = v_req.variant_id for update;
    if v_price is distinct from v_req.current_price_paise then
      raise exception 'The price changed after this request was made; reject it and ask for a new one' using errcode = '22023';
    end if;
    update public.product_variants set price_paise = v_req.proposed_price_paise, updated_at = now() where id = v_req.variant_id;
  end if;
  update public.zone_price_change_requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = p_actor_id, decided_at = now(), decision_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
  where id = p_request_id;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, case when p_approve then 'price_change_approved' else 'price_change_rejected' end, 'product_variant', v_req.variant_id,
          jsonb_build_object('request_id', p_request_id, 'zone_id', v_req.zone_id, 'from', v_req.current_price_paise, 'to', v_req.proposed_price_paise));
  return jsonb_build_object('request_id', p_request_id, 'status', case when p_approve then 'approved' else 'rejected' end);
end;
$$;

-- Order status: admins and managers as before; a Zone Admin only for orders in their own zone, and never to cancel
-- an order that has been paid online (a refund is needed, which is a Super Admin task). Otherwise unchanged.
create or replace function public.admin_update_order_status(p_actor_id uuid, p_order_id uuid, p_status text, p_reason text DEFAULT NULL::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_order public.orders%rowtype; v_item record; v_inv public.inventory%rowtype; v_zone_only boolean := false;
begin
  if p_actor_id is null or p_order_id is null or p_status not in ('pending','confirmed','processing','packed','out_for_delivery','delivered','cancelled') then
    raise exception 'Invalid order update' using errcode = '22023';
  end if;
  if not exists (select 1 from public.user_roles where user_id = p_actor_id and role in ('admin','manager')) then
    if not exists (select 1 from public.zone_admins where user_id = p_actor_id) then
      raise exception 'Not authorized' using errcode = '42501';
    end if;
    v_zone_only := true;
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    if v_zone_only then raise exception 'Not authorized' using errcode = '42501'; end if;
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
  if v_zone_only then
    if v_order.delivery_zone_id is null or not exists (
        select 1 from public.zone_admins where zone_id = v_order.delivery_zone_id and user_id = p_actor_id) then
      raise exception 'Not authorized' using errcode = '42501';
    end if;
    if p_status = 'cancelled' and v_order.payment_status in ('paid','partially_refunded') then
      raise exception 'Only a Super Admin can cancel an order that has been paid, because a refund is needed' using errcode = '42501';
    end if;
  end if;
  if v_order.status = p_status then return jsonb_build_object('order_id', p_order_id, 'status', p_status, 'unchanged', true); end if;
  if v_order.status in ('delivered','cancelled','refunded') then raise exception 'This order is already closed' using errcode = '22023'; end if;
  if p_status = 'confirmed' and v_order.payment_method = 'razorpay' and v_order.payment_status <> 'paid' then
    raise exception 'This order is waiting for its online payment; confirm it after the payment is received' using errcode = '22023';
  end if;

  if p_status = 'cancelled' then
    if v_order.status = 'out_for_delivery' then raise exception 'An out-for-delivery order cannot be cancelled here' using errcode = '22023'; end if;
    for v_item in select variant_id, quantity from public.order_items where order_id = p_order_id and variant_id is not null loop
      select * into v_inv from public.inventory where variant_id = v_item.variant_id for update;
      if found and v_inv.quantity_reserved > 0 then
        update public.inventory set quantity_reserved = greatest(0, quantity_reserved - v_item.quantity), updated_at = now()
        where variant_id = v_item.variant_id;
        insert into public.inventory_transactions(variant_id, transaction_type, quantity_delta, reference_type, reference_id, notes, created_by)
        values (v_item.variant_id, 'release', least(v_item.quantity, v_inv.quantity_reserved), 'order', p_order_id, 'Reservation released after order cancellation', p_actor_id);
      end if;
    end loop;
    update public.orders set status = 'cancelled', cancellation_reason = nullif(left(coalesce(p_reason, ''), 500), ''),
      cancelled_at = now(), updated_at = now() where id = p_order_id;
    update public.payments set status = 'failed', updated_at = now() where order_id = p_order_id and provider = 'cod' and status = 'created';
    update public.payments set status = 'failed', updated_at = now() where order_id = p_order_id and provider = 'razorpay' and status in ('created','failed');
    update public.delivery_assignments set status = 'reassigned', updated_at = now()
    where order_id = p_order_id and status in ('assigned','accepted');
  elsif p_status = 'delivered' then
    if nullif(btrim(coalesce(p_reason, '')), '') is null then
      raise exception 'Give a reason when confirming this order''s delivery manually' using errcode = '22023';
    end if;
    perform private.complete_order_delivery(p_order_id, p_actor_id);
    update public.delivery_assignments set status = 'delivered', delivered_at = now(), updated_at = now()
    where order_id = p_order_id and status = 'picked_up';
  else
    if p_status = 'confirmed' and v_order.status <> 'pending' then raise exception 'Only pending orders can be confirmed' using errcode = '22023'; end if;
    if p_status = 'processing' and v_order.status <> 'confirmed' then raise exception 'Confirm the order before packing starts' using errcode = '22023'; end if;
    if p_status = 'packed' and v_order.status <> 'processing' then raise exception 'Order must be processing before it is packed' using errcode = '22023'; end if;
    if p_status = 'out_for_delivery' and v_order.status <> 'packed' then raise exception 'Order must be packed before dispatch' using errcode = '22023'; end if;
    if p_status = 'pending' then raise exception 'Orders cannot be moved back to pending' using errcode = '22023'; end if;
    update public.orders set status = p_status,
      confirmed_at = case when p_status = 'confirmed' then now() else confirmed_at end, updated_at = now()
    where id = p_order_id;
  end if;

  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, 'order_status_updated', 'order', p_order_id,
          jsonb_build_object('from', v_order.status, 'to', p_status, 'reason', left(coalesce(p_reason, ''), 500))
          || case when v_zone_only then jsonb_build_object('as_zone_admin', true) else '{}'::jsonb end
          || case when p_status = 'cancelled' and v_order.payment_status in ('paid','partially_refunded') then jsonb_build_object('refund_required', true) else '{}'::jsonb end);
  return jsonb_build_object('order_id', p_order_id, 'status', p_status)
         || case when p_status = 'cancelled' and v_order.payment_status in ('paid','partially_refunded') then jsonb_build_object('refund_required', true) else '{}'::jsonb end;
end;
$function$;

-- Server-side only (called by admin-ops with the verified caller as p_actor_id).
do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_assign_zone_admin(uuid,uuid,uuid)',
    'public.admin_remove_zone_admin(uuid,uuid,text)',
    'public.zone_submit_price_change(uuid,uuid,uuid,integer,text)',
    'public.admin_decide_price_change(uuid,uuid,boolean,text)',
    'public.admin_update_order_status(uuid,uuid,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
