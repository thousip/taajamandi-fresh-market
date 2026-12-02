# Development progress — feature/instant-advance-delivery

Resume here in a fresh session. QA Supabase only: `tcdpbutitfrtunarhxhz`. Production (`qebdpjzhbqzjbvjqeztl`, `main` 162ab0f) is untouched.

## Stages
| # | Stage | State | Commit |
|---|---|---|---|
| 1 | Instant + Advance: modes, checkout groups, bookings, group payments | Done, on QA | e47a3ee, a0544af, 5af84ac |
| 2 | Auto-confirmation, Advance booking limits, prepaid bulk orders, notification outbox | Done, migration on QA | 1342f43 |
| 3 | create-order v10 (bulk mode) | Deployed to QA | — |
| 4 | payment-ops: reconcile expires unpaid bulk offers | Deployed to QA (v29) | 68880fc |
| 5 | Bulk payment UI (My bargains → Review and pay), admin bargain payment state + stock | Done | this commit |
| 6 | Loading screen + performance audit + hot-path indexes (QA) | Done | 8caf3e6 |
| 8 | Super Admin + Zone Admin (one per zone, own-zone orders/slots, price approval); migration on QA, admin-ops v31 | Done, on QA | this commit |
| 9 | UI corrections: header, gift modal, gift checkout label, branded loader, one delivery zone (QA), admin-ops v32 | Done, on QA | this commit |
| 7 | Docs in docs/: ZONE_INVENTORY_ARCHITECTURE, ADMIN_PERMISSION_MATRIX, BARGAIN_ORDER_ARCHITECTURE, PERFORMANCE_AUDIT, API_SETUP_GUIDE, QA_TEST_REPORT, NEXT_STEPS | Done | this commit |

## Migrations (QA, in order)
- `20261201100000_instant_advance_checkout.sql` (rollback in `supabase/rollback/`)
- `20261202100000_auto_confirm_bargain_orders.sql` (rollback in `supabase/rollback/`; roll back 2 Dec before 1 Dec)
- `20261202110000_hot_path_indexes.sql`
- `20261203100000_zone_admins.sql` (rollback in `supabase/rollback/`; refuses while Zone Admins are assigned)
- `20261204100000_merge_delivery_zones.sql` (function only; QA zones combined into "Main delivery zone")

## Tests (last run)
- Database (PGlite): 95/95 — `SCHEMA_JSON=<schema export> PGLITE_DIR=<pglite folder> node --test supabase/tests/backend.test.mjs`
- Storefront (jsdom): 136/136 — `node --test storefront-tests/run-tests.mjs`
- Others unchanged: policies+PWA 6, staff 10, env 8, Razorpay 10, SMS 8 (needs SW_DIR), notifications 3, vitest 30

## Blockers / needs the owner
- Real Razorpay test-mode payment tests: **skipped by the owner (2 Dec 2026).** Not run; must be run before payments go live.
- Zone Admin: built on QA (see ADMIN_PERMISSION_MATRIX.md). No account is assigned; the owner assigns one to try it.

## Exact next action
Waiting for the owner: review of the preview, including Zone Admin. Real payment tests were skipped by the owner and remain a pre-launch requirement for online payments. All safe QA work is done.
