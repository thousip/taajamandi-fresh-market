# Instant + Advance delivery — architecture (1 Dec 2026)

**Branch:** `feature/instant-advance-delivery`, built on production `main` (`162ab0f`). Work is QA only. Production has not been changed.

## 1. What existed before this work (inspected)

| Area | Existing implementation |
|---|---|
| Storefront | `index.html` loads `rules.js`, `store.js`, `admin.js`, `extras.js`, `admin-extra.js`, `ui.js` and `app.js`, in that order (plain scripts). |
| Delivery types | `orders.delivery_type` is `same_day` or `advance`. Booking rules are enforced by the `trg_orders_delivery_schedule` trigger and mirrored in `create-order`. |
| Per-product modes | `products.instant_delivery_enabled` (same_day) and `products.next_day_delivery_enabled` (advance). Independent; checked at commit by the deferred `order_items_delivery_mode` trigger (28 Nov). |
| Stock | `inventory` (on hand, reserved, low-stock threshold) per **size**, **not per zone**. `product_variants.track_stock` opts a size into reservation. `inventory_reservations` holds per-order reservations, released on cancel and consumed on delivery. |
| Checkout | `create-order` Edge Function → `create_order_from_cart_v3` (coupon, free offer) → 8-arg `create_order_from_cart` (slot capacity, delivery type and date) → 6-arg base (prices, deals, gifts, delivery fee, membership, payment row). It consumes the **whole basket** as **one order**. |
| Basket | `cart_items` is unique per `(cart_id, variant_id)`, so there is one line per size. Guest baskets are merged by `merge_guest_cart`. |
| Payments | Razorpay through `payment-ops` (start, verify, abandon, reconcile) and `razorpay-webhook`, both applied by `apply_order_payment`, which is idempotent by event id. One `payments` row per order, with unique Razorpay order and payment ids. |
| Zones | `delivery_zones` (fee, free-delivery minimum, minimum order) and `delivery_slots` (optionally per zone, with capacity). Serviceability uses one GPS boundary (7.4 km). |
| Roles | `admin`, `manager`, `inventory_staff`, `packer_staff`, `delivery_staff`, `customer`. **No owner or zone-admin role, and no zone scoping** on any table. |
| SMS | `send-sms-otp` (MSG91 via the Supabase Send SMS hook) is on QA only, not configured. |
| Notifications | None (no email, SMS or WhatsApp sending for orders). |

## 2. Design (implemented on this branch)

**Basket lines carry a delivery mode.**
- `cart_items.delivery_mode` is `instant`, `advance` or null for older lines. A basket line is unique per size **and** mode, so the same product can be in the basket as Instant and as Advance.
- A trigger on `cart_items` refuses a mode the product doesn't allow. It also refuses Instant for a tracked size with no stock left.

**Checkout group: one payment, separate fulfilment.**
- `checkout_groups` holds the reference, the customer, an idempotency key, the combined total, the payment status and the Razorpay order and payment ids.
- `orders.checkout_group_id` links each child order.
- `create_checkout_group` (service role only, called by `create-order`):
  1. splits the basket by mode;
  2. creates the Instant child (`same_day`, today, slot) and the Advance child (`advance`, date, slot) through the **existing** `create_order_from_cart_v3`, so prices, deals, coupons, free offers, slots, booking rules and payment rows are unchanged;
  3. charges the delivery fee **once** on the combined basket, assigned to the Instant child; a membership free delivery counts once;
  4. checks the total the customer saw;
  5. does all of it in one transaction, so it either completes fully or not at all.
- **Repeat submissions** with the same key return the existing group.
- **Single-mode baskets** keep the existing single-order path. Nothing changes for them.

**Stock and bookings (the same reservation system, no second stock model).**
- **Instant line, tracked size:** reserved at checkout by the existing conditional update. If there isn't enough stock, the checkout is refused.
- **Advance line, tracked size:** reserved if stock exists. Otherwise the line is marked `fulfilment_status = 'awaiting_procurement'`, with no reservation and no negative stock.
- **Untracked sizes** (supplier-fulfilled) behave as today: no reservation, never "awaiting".
- **`allocate_incoming_inventory`** (admin or manager, through `admin-ops`) allocates available stock to awaiting bookings oldest first. It stops at the first booking that doesn't fit (strict first-in, first-out, so no one is skipped), locks the stock row, marks each line `allocated`, and writes reservation, transaction and audit rows. A line is never allocated twice.
- **Cancelling** releases reservations through the existing trigger. Awaiting lines hold nothing, so nothing is released.

**Payments for a group.**
- **`payment-ops start`:** for a group it creates **one** Razorpay order for the group total (`attach_razorpay_group`).
- **`apply_order_payment`:** recognises a group's Razorpay order and applies the outcome (captured, authorized, failed, refunded) to the group and every child, in one locked step. Repeated webhook events, a second successful payment (flagged for refund) and late failures follow the existing single-order rules.
- **`abandon` and `reconcile`:** cancel or sync every child of an unpaid group. `expire_unpaid_online_order` puts each line back in the basket **with its mode**.

**Delivery-type setting.**
- The 8-argument checkout wrapper stores the requested delivery type in a transaction-local setting (`taaja.delivery_type`) before creating the order lines.
- The stock trigger uses that setting, because the order's own delivery type is only set after its lines are inserted.

## 3. Capability map (asked for → where it lives)

| Capability | Implementation |
|---|---|
| get_instant_products | Client filter over the catalogue: `instant_delivery_enabled`, active, in stock (`catalogue_stock`); "Instant" virtual category |
| get_product_delivery_options | `products.*` flags + `catalogue_stock` (reused) |
| get_zone_product_availability | **Proposal** (zone stock, §4) — today stock is per size, not per zone |
| get_available_delivery_slots | **new** `get_available_delivery_slots(zone, date, type)` |
| validate_delivery_selection | **new** `cart_items` mode trigger + existing deferred mode check |
| validate_checkout / create_checkout_group / create_instant_order / create_advance_order | **new** `create_checkout_group` (reuses `create_order_from_cart_v3` for each child) |
| reserve_instant_inventory / release_inventory_reservation | existing reservation triggers (extended for Advance bookings) |
| create_payment_order / verify_payment / handle_payment_webhook / process_checkout_payment | `payment-ops` (start/verify/abandon/reconcile extended for groups), `razorpay-webhook` (unchanged), `apply_order_payment` (extended), **new** `attach_razorpay_group` |
| process_refund | Existing: refunds are made in the Razorpay dashboard; the refund webhook updates the group and children (no automatic refund API calls) |
| create_advance_booking / get_advance_booking_status | Advance child order + `order_items.fulfilment_status` |
| allocate_incoming_inventory / update_booking_fulfilment | **new** `allocate_incoming_inventory` (via `admin-ops allocate_bookings`); fulfilment uses the existing order status flow |
| get_zone_admin_dashboard / get_zone_orders / get_zone_inventory / submit / approve zone price change / manage_zone_admin_assignment | **Proposal** (zone admin, §4) — no zone roles exist yet |

## 4. Proposals that need your decision (not built)

**A. Stock per zone.**
- **Schema:** `zone_inventory(zone_id, variant_id, quantity_on_hand, quantity_reserved, low_stock_threshold)`, plus a `zone_id` on `inventory_reservations` and `inventory_transactions`.
- **Behaviour:** Instant reserves from the customer's zone row only. The existing `inventory` row stays as the store-wide total for untracked or legacy use.
- **Migration:** start with one row per active zone for tracked sizes. Today's stock would need to be split by zone, and that split is a business decision.
- **Today:** all 7 areas are served from one store (one GPS circle), so one stock pool matches reality. Zone stock is only worth adding when there is more than one dispatch point.

**B. Zone Admin roles.**
- **Schema:**
  - a `zone_admins(zone_id unique, user_id)` table, which gives exactly one Zone Admin per zone;
  - an `owner` role above `admin`;
  - `private.can_manage_zone(zone_id)` used in RLS for orders, inventory and slots;
  - a `zone_price_changes` table with an approval flow;
  - `admin-ops` actions limited by zone.
- **Rule:** only the owner can assign zone admins.
- **Impact:** this touches RLS on several tables and every admin function. I couldn't find a record of the "previously agreed rule" in this project, so I'm asking before building it.

## 5. Update 2 Dec 2026 — automatic confirmation and booking limits (QA)
- `private.try_auto_confirm(order)` is the single place that confirms an order automatically. It needs:
  - the order is pending;
  - payment is done (COD follows the existing COD policy);
  - no line is waiting for stock;
  - all sizes and products are still active and available.
- It runs after checkout, after a verified payment (trigger on `orders.payment_status`) and after stock is allocated to a booking (trigger on `order_items.fulfilment_status`).
- Switch: `store_settings.auto_confirm_orders` (on in QA).
- Advance bookings beyond stock are capped by `product_variants.advance_booking_limit` (blank = no limit). The size row is locked so two checkouts cannot pass the limit together.
- Zone stock and Zone Admin: decided in ZONE_INVENTORY_ARCHITECTURE.md and ADMIN_PERMISSION_MATRIX.md.
