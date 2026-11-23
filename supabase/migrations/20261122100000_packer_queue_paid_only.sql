-- Payment safety (22 Nov 2026): unpaid online (Razorpay) orders never appear in the packer queue. Cash on Delivery
-- orders are unchanged. Online orders appear only once payment_status = 'paid' (set only by the verified payment path).
-- Admins already cannot confirm an unpaid online order, and packing requires a confirmed order.
-- Rollback: supabase/rollback/20261122100000_packer_queue_paid_only_rollback.sql
CREATE OR REPLACE FUNCTION public.packer_queue()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.has_any_role(array['packer_staff']) then
    raise exception 'Packer access required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(o_json order by o_sort_date, o_placed)
    from (
      select o.delivery_date as o_sort_date, o.placed_at as o_placed,
        jsonb_build_object(
          'id', o.id, 'order_number', o.order_number, 'status', o.status,
          'delivery_date', o.delivery_date, 'delivery_type', o.delivery_type,
          'slot_label', s.label, 'area', o.delivery_address_snapshot->>'area',
          'customer_note', o.customer_note, 'placed_at', o.placed_at, 'updated_at', o.updated_at,
          'items', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', oi.id, 'product_name', oi.product_name, 'variant_name', oi.variant_name,
              'quantity', oi.quantity, 'unit', pv.unit, 'unit_quantity', pv.quantity,
              'image_path', (select pi.storage_path from public.product_images pi
                             where pi.product_id = pv.product_id order by pi.is_primary desc, pi.sort_order limit 1),
              'check', (select jsonb_build_object('status', c.status, 'weighed_quantity', c.weighed_quantity,
                                                  'note', c.note, 'checked_at', c.checked_at)
                        from public.order_item_checks c where c.order_item_id = oi.id)
            ) order by oi.product_name)
            from public.order_items oi left join public.product_variants pv on pv.id = oi.variant_id
            where oi.order_id = o.id), '[]'::jsonb)
        ) as o_json
      from public.orders o
      left join public.delivery_slots s on s.id = o.delivery_slot_id
      where (o.status in ('pending','confirmed','processing')
         or (o.status = 'packed' and o.updated_at > now() - interval '24 hours'))
        and (o.payment_method <> 'razorpay' or o.payment_status = 'paid')
      limit 200
    ) q), '[]'::jsonb);
end;
$function$;
