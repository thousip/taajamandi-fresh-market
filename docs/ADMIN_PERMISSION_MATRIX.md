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

## Super Admin and Zone Admin (built 3 Dec 2026, QA only)
Super Admin is the existing `admin` role. `manager` keeps its store-wide powers. A Zone Admin is an account listed in `zone_admins` for one zone; the table's primary key is the zone, so **a zone can have only one Zone Admin** (enforced by the database).

| Action | Super Admin (admin) | Manager | Zone Admin |
|---|---|---|---|
| Assign or remove Zone Admins | yes (audited) | no | no |
| Approve or reject price changes | yes (audited) | no | no |
| Global settings, payments, categories, products, stock | yes | yes | no |
| Zones and delivery fees | yes | yes | no (read own zone only) |
| Delivery slots | all zones | all zones | own zone: read, add, edit, switch off (no delete) |
| See orders and order lines | all | all | own zone only (RLS) |
| Customer profiles, payments, audit log | yes | yes | no (only the delivery address on the order) |
| Move an order through its status | all | all | own zone only, checked in the database |
| Cancel an order that was paid | yes (refund flagged) | yes | **no** (needs a refund) |
| Ask for a price change | — | — | own zone; one pending request per size |
| Bulk offers, staff, riders, reports | yes | as before | no |
| Other zones | yes | yes | never |

How it is enforced:
- RLS policies added (existing ones unchanged): own-zone orders, order lines, zone and slots, via `private.is_zone_admin(zone)`.
- `zone_admins` and `zone_price_change_requests` have no client writes; anon cannot read them.
- `admin_assign_zone_admin`, `admin_remove_zone_admin`, `zone_submit_price_change`, `admin_decide_price_change` and `admin_update_order_status` run only on the server (service role, called by `admin-ops` with the verified caller).
- `admin-ops` lets a Zone Admin do only two things (order status for own-zone orders, price requests); everything else returns 403.
- Prices are store-wide: an approved change applies to every zone. Approval is refused if the price changed after the request.
- Stock stays central (see ZONE_INVENTORY_ARCHITECTURE.md), so a Zone Admin cannot see or change stock.

Not built: an `owner` role above `admin`, per-zone prices and per-zone stock.

No account has been made a Zone Admin. A Super Admin assigns one in Admin → Zone Admins, using the email of an existing account.
