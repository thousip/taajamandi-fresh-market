-- Indexes for foreign keys on paths the storefront and admin use often (2 Dec 2026, from the Supabase performance
-- advisor). Additive only; no data or policy change. Rollback: drop the indexes (see the rollback file).
create index if not exists product_images_product_id_idx on public.product_images (product_id);
create index if not exists cart_items_variant_id_idx on public.cart_items (variant_id);
create index if not exists delivery_slots_zone_id_idx on public.delivery_slots (zone_id);
create index if not exists orders_delivery_zone_id_idx on public.orders (delivery_zone_id);
create index if not exists orders_delivery_slot_id_idx on public.orders (delivery_slot_id, delivery_date);
create index if not exists bargain_requests_order_id_idx on public.bargain_requests (order_id) where order_id is not null;
create index if not exists notification_outbox_user_id_idx on public.notification_outbox (user_id);
