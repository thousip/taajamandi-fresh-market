# QA test report — Instant + Advance, auto-confirmation, bulk orders, performance (2 Dec 2026)

Branch `feature/instant-advance-delivery`. QA Supabase only. Production unchanged (`main` 162ab0f).

## Automated suites (all executed on 2 Dec 2026)
| Suite | Passed | Failed |
|---|---|---|
| Database (PGlite: all migrations + rollbacks) | 87 | 0 |
| Storefront (jsdom) | 127 | 0 |
| Policies + PWA | 6 | 0 |
| Staff app | 10 | 0 |
| env-config | 8 | 0 |
| Razorpay helpers | 10 | 0 |
| Notification placeholder | 3 | 0 |
| SMS hook (mocked) | 8 | 0 |
| vitest | 30 | 0 |
| **Total** | **289** | **0** |

## Coverage of the requested scenarios
| Area | Scenario | Result |
|---|---|---|
| Instant | Stock available → reserved and auto-confirmed (AC 1, IA 6) | Pass |
| Instant | Zero stock refused; quantity beyond stock refused (IA 1–4, 10–11) | Pass |
| Instant | Simultaneous checkouts (race: second customer takes the stock) (IA 10–11) | Pass |
| Instant | Duplicate checkout returns the same checkout (IA 9) | Pass |
| Advance | Stock available → confirmed; zero stock → Awaiting stock; allocation → confirmed (AC 2, IA 12–13) | Pass |
| Advance | Booking limit reached; cancelled booking frees its place (AC 4) | Pass |
| Bulk | Submitted, accepted, countered; notifications recorded as dry run (AC 5, AC 7) | Pass |
| Bulk | Awaiting payment; no order before payment; not in the packing queue; admin cannot confirm (AC 5–6) | Pass |
| Bulk | COD blocked by database constraint and by `create-order` (AC 6, storefront bulk test) | Pass |
| Bulk | Verified payment confirms; wrong amount, repeated webhook, second payment (AC 6) | Pass |
| Bulk | Offer expiry; payment after expiry flagged for refund (AC 7–8) | Pass |
| Bulk | Stock gone after acceptance: Instant refused before charge; Advance waits (AC 9) | Pass |
| Mixed | One payment, two orders, one fee, combined free-delivery rule, duplicate checkout, separate tracking (IA 6–9, 14–18) | Pass |
| Mixed | Coupons | Not supported for mixed baskets: the UI hides the coupon box and explains why. Single-mode baskets keep coupons (existing tests pass) |
| Security | Other customer's offer and checkout invisible; server-only functions; no client writes; price and limit tampering refused (IA 19, AC 10) | Pass |
| Security | Zone Admin cross-zone tests | **Blocked:** Zone Admin not built (awaiting your decision) |
| Payment | Real Razorpay test-mode payment | **Skipped by the owner (2 Dec 2026).** Not run. Payment verification logic is covered by the offline tests above; a real test-mode payment must still be run before online payments go live |

## Executed on QA (not only offline)
- Three migrations applied. Function grants checked.
- `create_checkout_group` smoke test inside a rolled-back transaction; nothing kept, verified afterwards.
- Edge Functions deployed: `create-order` v10, `payment-ops` v29, `admin-ops` v30. Unauthenticated calls return 401.
- Browser checks on the local QA build: Instant tile first, `/instant` page, delivery selector, separate Instant and Advance lines, grouped basket. One QA account's basket was briefly used and restored to empty.
- Performance measurements: see PERFORMANCE_AUDIT.md.

## Known limitations
- Coupons only on single-delivery baskets.
- Stock is store-wide, not per zone (decision in ZONE_INVENTORY_ARCHITECTURE.md).
- A group refund marks both child orders with the group's refund status.
- Minimum order is checked per child order (all QA zones have a minimum of 0).
- The Pane screenshots were unreliable this session, so browser checks were verified by reading the page.
