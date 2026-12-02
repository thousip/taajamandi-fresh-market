# QA test report — Instant + Advance, auto-confirmation, bulk orders, performance (2 Dec 2026)

Branch `feature/instant-advance-delivery`. QA Supabase only. Production unchanged (`main` 162ab0f).

## Automated suites (all executed on 2 Dec 2026)
| Suite | Passed | Failed |
|---|---|---|
| Database (PGlite: all migrations + rollbacks) | 95 | 0 |
| Storefront (jsdom) | 140 | 0 |
| Policies + PWA | 6 | 0 |
| Staff app | 10 | 0 |
| env-config | 8 | 0 |
| Razorpay helpers | 11 | 0 |
| Notification placeholder | 3 | 0 |
| SMS hook (mocked) | 8 | 0 |
| vitest | 30 | 0 |
| **Total** | **311** | **0** |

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
| Zone Admin | One per zone; only a Super Admin assigns or removes; audited; no client writes (ZA 1) | Pass |
| Zone Admin | Sees only own-zone orders and lines; no profiles, payments, audit log, stock, prices or settings (ZA 2) | Pass |
| Zone Admin | Status changes only for own zone; cannot cancel a paid order; access ends on removal; managers unchanged (ZA 3) | Pass |
| Zone Admin | Slots: add and edit own zone only, no delete, no zone fee changes (ZA 4) | Pass |
| Zone Admin | Price request → Super Admin approval; stale approval refused; managers cannot approve (ZA 5) | Pass |
| Zone Admin | Rollback refuses while assignments exist; leaves orders, slots and prices untouched (ZA rollback) | Pass |
| Zone Admin | Screens: zone-only tabs and orders, slot and price forms, Super Admin assign/approve, no tab for managers (3 storefront tests) | Pass |
| UI (4 Dec) | Clean header and staff tools in Account; gift modal (no alert); gift checkout says Continue to payment; branded loader with Try again; one delivery zone with areas (see UI_CORRECTIONS_2026-12-04.md) | Pass |
| Categories (5 Dec) | Exactly six tiles in order; fixed grid (3 × 2 phone, 6 desktop, no horizontal scroll); each opens its page; empty and coming-soon states; other categories linked | Pass |
| Basket (5 Dec) | Switch on every line; switching keeps quantity and moves only that line; impossible mode disabled with reason; same size in both modes; combining without duplicates; refresh restores modes and quantities | Pass |
| Payment UI (5 Dec) | Methods listed from the Razorpay account; failed config check not cached; online hidden without config | Pass |
| Payment | Real Razorpay test-mode payment | **Skipped by the owner (2 Dec 2026).** Not run. Payment verification logic is covered by the offline tests above; a real test-mode payment must still be run before online payments go live |

## Executed on QA (not only offline)
- Three migrations applied. Function grants checked.
- `create_checkout_group` smoke test inside a rolled-back transaction; nothing kept, verified afterwards.
- Edge Functions deployed: `create-order` v10, `payment-ops` v29, `admin-ops` v32. Unauthenticated calls return 401.
- Zone Admin migration applied (3 Dec); function grants checked (server-only); security advisor shows no new warnings; no Zone Admin assigned.
- Browser checks on the local QA build: Instant tile first, `/instant` page, delivery selector, separate Instant and Advance lines, grouped basket. One QA account's basket was briefly used and restored to empty.
- Performance measurements: see PERFORMANCE_AUDIT.md.

## Known limitations
- Coupons only on single-delivery baskets.
- Stock and prices are store-wide, not per zone (decision in ZONE_INVENTORY_ARCHITECTURE.md).
- Zone Admin was checked by automated tests and on QA (permissions, advisor, 401 without sign-in). No real Zone Admin account was created, so the screens were not tried with a signed-in Zone Admin.
- A group refund marks both child orders with the group's refund status.
- Minimum order is checked per child order (all QA zones have a minimum of 0).
- The Pane screenshots were unreliable this session, so browser checks were verified by reading the page.
