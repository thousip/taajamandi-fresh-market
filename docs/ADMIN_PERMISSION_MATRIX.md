# Admin permission matrix (2 Dec 2026)

Every check below is enforced in the database (RLS and server functions) or in Edge Functions, not only in the website.

## Roles that exist today
| Action | customer | packer_staff | delivery_staff | inventory_staff | manager | admin |
|---|---|---|---|---|---|---|
| Own basket, orders, bulk offers, payments | yes | — | — | — | — | — |
| Read another customer's orders or offers | no | no | no | no | yes | yes |
| Packing queue (paid or COD orders only) | — | yes | — | — | — | — |
| Own delivery assignments | — | — | yes | — | — | — |
| Products, prices, stock, booking limits | no | no | no | per existing policies | yes | yes |
| Confirm, cancel or dispatch orders (`admin-ops`) | no | no | no | no | yes | yes |
| Allocate arrived stock to bookings | no | no | no | no | yes | yes |
| Accept, counter or reject bulk offers | no | no | no | no | yes | yes |
| Invite or remove staff | no | no | no | no | no | **admin only** |
| Payment reconciliation (`payment-ops reconcile`) | no | no | no | no | yes | yes |
| Store settings (switches, auto-confirm) | no | no | no | no | yes | yes |

Tested in the database suite:
- a customer cannot read or write another customer's offer, checkout or notification;
- group, bulk, allocation and expiry functions run only on the server;
- a customer cannot change prices, booking limits or an agreed amount;
- COD on a bulk order is refused by a database constraint.

## Proposed Super Admin and Zone Admin (not built — needs your go-ahead)
| Action | Super Admin | Zone Admin |
|---|---|---|
| Manage admins; assign or remove Zone Admins (one per zone) | yes | no |
| Global settings, payment configuration, categories, global products | yes | no |
| Delivery configuration (zones, fees) | yes | own zone's slots only |
| See orders and bookings | all | own zone only |
| Stock and allocation | all | own zone only (needs zone stock) |
| Price changes | approve | submit for approval |
| Other zones | yes | never |

Why it is not built yet:
- With one central stock (see ZONE_INVENTORY_ARCHITECTURE.md), a Zone Admin could only filter orders by area.
- Building it properly changes RLS on orders, order items, slots and inventory, and every admin function.

**Recommendation:** build it together with zone stock, when a second dispatch point exists.

Planned design:
- a `zone_admins (zone_id primary key, user_id)` table, which allows exactly one Zone Admin per zone;
- `private.can_manage_zone(zone_id)` used in RLS;
- an `owner` role above `admin`;
- a `zone_price_changes` approval table.

No account was given extra privileges during this work.
