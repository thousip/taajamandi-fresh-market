# Instant + Advance delivery — QA test report (1 Dec 2026)

Branch `feature/instant-advance-delivery` (commits e47a3ee, a0544af and later). QA Supabase `tcdpbutitfrtunarhxhz` only. **Production was not modified** (production deployment is still `main` 162ab0f).

## Automated tests (executed)
| Suite | Result |
|---|---|
| Database (PGlite, migrations + 14 new Instant/Advance tests) | 75/75 |
| Storefront (jsdom, 7 new) | 124/124 |
| Policies + PWA | 6/6 |
| Staff app | 10/10 |
| env-config | 8/8 |
| Razorpay helpers | 10/10 |
| SMS hook (mocked) | 8/8 |
| Notification placeholder (new) | 3/3 |
| vitest | 30/30 |

## Scenarios (database tests IA 1–20, all passed)
1–4 mode allowed per product; Instant needs stock; Advance allowed at zero stock · 5 same size in both modes = two lines · 6–7 mixed basket → one group, two orders, fee once · 8 free delivery on combined value · 9 repeated submission returns the same checkout · 10–11 changed total / Instant stock race refuse everything, nothing reserved · 12 Advance at zero stock = awaiting procurement, no negative stock · 13 FIFO allocation, no skipping, no double allocation, release on cancel · 14–16 one Razorpay payment; wrong amount, failure, duplicate webhook, second payment flagged · 17 partial cancellation + partial refund · 18 unpaid group expires, stock released, items back with modes · 19 RLS and server-only functions; slot availability · 20 older baskets and guest merge keep working · rollback refuses with data, runs cleanly when empty.

## Executed on QA
- Migration applied; grants checked (group/allocation functions service-role only).
- Smoke test of `create_checkout_group` in a rolled-back transaction: 2 orders, ₹30 fee once (on Instant), repeat returned `duplicate`, basket emptied; verified afterwards that nothing was kept.
- `create-order`, `payment-ops`, `admin-ops` deployed to QA; unauthenticated calls return 401.
- Browser (local QA build): Instant tile first (134 products), `/instant` page, product delivery selector, two basket lines for one size, grouped basket with one fee note. Two basket rows written to a QA admin account during this check were removed again.

## Not executed (needs configuration or approval)
- Real Razorpay payment for a group (needs QA Razorpay test keys).
- Full group checkout in the browser with GPS (not done on a real account).
- Notifications/SMS sending (disabled by design).

## Known limitations
- Coupons only for single-delivery baskets. Stock is store-wide, not per zone (proposal A). Zone Admin roles not built (proposal B). Minimum order is checked per child order. A group refund marks both child orders with the group's refund status.
