-- 4 Dec 2026: one delivery zone with several areas.
--
-- The owner's decision: BHEL, RC Puram, MIG and the other listed localities are AREAS of one delivery zone, not
-- separate zones. delivery_zones already has an `areas` list, so no table changes are needed. This function lets a
-- Super Admin combine the active zones into one chosen zone:
--   * the chosen zone keeps its id, fees and minimum order; it receives every area name of the other active zones;
--   * the other active zones are switched off (never deleted), so past orders keep their zone;
--   * orders, payments, slots and GPS serviceability are not changed. Delivery eligibility still comes only from the
--     existing GPS check; no map boundary is created or activated here.
-- It refuses (and changes nothing) when the zones charge different fees or minimums, when another zone still has
-- active delivery slots, or when another zone has a Zone Admin, so no customer-facing rule changes silently.

create or replace function public.admin_merge_delivery_zones(p_actor_id uuid, p_target_zone_id uuid, p_name text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_target public.delivery_zones%rowtype; v_src record; v_areas text[]; v_ids uuid[] := '{}'; v_names text[] := '{}'; v_name text;
begin
  if p_actor_id is null or p_target_zone_id is null then raise exception 'Choose the zone to keep' using errcode = '22023'; end if;
  if not exists (select 1 from public.user_roles where user_id = p_actor_id and role = 'admin') then
    raise exception 'Only a Super Admin can combine delivery zones' using errcode = '42501';
  end if;
  perform 1 from public.delivery_zones where is_active order by id for update;
  select * into v_target from public.delivery_zones where id = p_target_zone_id for update;
  if not found then raise exception 'Zone not found' using errcode = 'P0002'; end if;
  if not v_target.is_active then raise exception 'Choose an active zone to keep' using errcode = '22023'; end if;
  v_name := coalesce(nullif(btrim(coalesce(p_name, '')), ''), v_target.name);
  if length(v_name) > 80 then raise exception 'Zone name is too long' using errcode = '22023'; end if;
  v_areas := coalesce(v_target.areas, '{}');
  for v_src in select * from public.delivery_zones where is_active and id <> p_target_zone_id order by name loop
    if v_src.delivery_fee_paise is distinct from v_target.delivery_fee_paise
       or v_src.free_delivery_min_paise is distinct from v_target.free_delivery_min_paise
       or v_src.minimum_order_paise is distinct from v_target.minimum_order_paise then
      raise exception 'Zone "%" has a different delivery fee or minimum order. Make them the same first.', v_src.name using errcode = '22023';
    end if;
    if exists (select 1 from public.delivery_slots where zone_id = v_src.id and is_active) then
      raise exception 'Zone "%" still has active delivery slots. Switch them off or move them first.', v_src.name using errcode = '22023';
    end if;
    if exists (select 1 from public.zone_admins where zone_id = v_src.id) then
      raise exception 'Zone "%" has a Zone Admin. Remove them first.', v_src.name using errcode = '22023';
    end if;
    v_areas := v_areas || coalesce(v_src.areas, array[v_src.name]);
    v_ids := v_ids || v_src.id; v_names := v_names || v_src.name;
  end loop;
  -- keep the first spelling of each area, in order
  select coalesce(array_agg(a order by ord), '{}') into v_areas from (
    select distinct on (lower(btrim(a))) btrim(a) a, ord from unnest(v_areas) with ordinality u(a, ord)
    where btrim(coalesce(a, '')) <> '' order by lower(btrim(a)), ord) d;
  update public.delivery_zones set name = v_name, areas = v_areas, updated_at = now() where id = p_target_zone_id;
  if array_length(v_ids, 1) > 0 then
    update public.delivery_zones set is_active = false, updated_at = now() where id = any(v_ids);
  end if;
  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_actor_id, 'delivery_zones_combined', 'delivery_zone', p_target_zone_id,
          jsonb_build_object('name', v_name, 'areas', to_jsonb(v_areas), 'switched_off_zone_ids', to_jsonb(v_ids), 'switched_off_zone_names', to_jsonb(v_names)));
  return jsonb_build_object('zone_id', p_target_zone_id, 'name', v_name, 'areas', to_jsonb(v_areas), 'switched_off', coalesce(array_length(v_ids, 1), 0));
end;
$$;
revoke all on function public.admin_merge_delivery_zones(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_merge_delivery_zones(uuid,uuid,text) to service_role;
