-- Rollback of 20261204100000_merge_delivery_zones.sql. Removes only the function; zones that were combined stay as they are
-- (re-activate a switched-off zone in Admin if needed; its id and areas were kept).
drop function if exists public.admin_merge_delivery_zones(uuid,uuid,text);
