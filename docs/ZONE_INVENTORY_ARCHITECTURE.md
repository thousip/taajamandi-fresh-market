# Zone inventory — decision (2 Dec 2026)

## What exists (inspected on QA)
- One `inventory` row per size, holding stock on hand and stock reserved. There is no zone column.
- Reservations (`inventory_reservations`), stock movements (`inventory_transactions`) and purchase receiving all work on that one stock pool.
- All 7 delivery areas are served from one store, inside one GPS circle of 7.4 km.

## Options
| | A. Stock per zone | B. One central stock (today) |
|---|---|---|
| Fits operations | Only when there are several dispatch points (dark stores) | Yes: one store serves every area |
| Overselling risk | Higher: stock must be split by hand and moved between zones | Low: one atomic counter |
| Migration | New `zone_inventory` table; reservations and movements need a zone; today's stock must be split (a business decision) | None |
| Purchase receiving | Must say which zone receives the goods | Unchanged |
| Instant availability | Exact per zone | The same for every area (correct, since it is one store) |

## Decision
**B: keep one central stock now.**
- Zone stock is only worth adding when a second dispatch point opens.
- Splitting one physical shelf into virtual zones would create false "sold out" and "in stock" answers.

## When a second dispatch point opens (design ready, not built)
1. Add `zone_inventory (zone_id, variant_id, on_hand, reserved)` with a unique key on (zone, size).
2. Add a `zone_id` column to `inventory_reservations` and `inventory_transactions`.
3. Change the reservation trigger to reserve from the order's zone with the same conditional update. Reserving stock from another zone is impossible because the zone is part of the key.
4. Make purchase orders receive stock into a zone.
5. Copy today's stock into the first zone, then switch the other areas over one at a time.

## What is per zone today
- Delivery fee, free-delivery minimum, minimum order and delivery slots.
- Advance booking limits are per size (`product_variants.advance_booking_limit`), not per zone, for the same reason as the stock.
