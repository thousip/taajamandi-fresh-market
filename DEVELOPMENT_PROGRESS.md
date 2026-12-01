# Development progress — feature/instant-advance-delivery

Resume here in a fresh session. QA Supabase only: `tcdpbutitfrtunarhxhz`. Production (`qebdpjzhbqzjbvjqeztl`, `main` 162ab0f) is untouched.

## Stages
| # | Stage | State | Commit |
|---|---|---|---|
| 1 | Instant + Advance: modes, checkout groups, bookings, group payments | Done, on QA | e47a3ee, a0544af, 5af84ac |
| 2 | Auto-confirmation, Advance booking limits, prepaid bulk orders, notification outbox | Done, migration on QA | 1342f43 |
| 3 | create-order v10 (bulk mode) | Deployed to QA | — |
| 4 | payment-ops: reconcile expires unpaid bulk offers | **Committed, not yet deployed to QA** | — |
| 5 | Bulk payment UI (My bargains → Review and pay), admin bargain payment state + stock | Done | this commit |
| 6 | Loading screen + performance audit | Next | |
| 7 | Docs: zone decision, permission matrix, bargain architecture, API guide, QA report, next steps | Pending | |

## Migrations (QA, in order)
- `20261201100000_instant_advance_checkout.sql` (rollback in `supabase/rollback/`)
- `20261202100000_auto_confirm_bargain_orders.sql` (rollback in `supabase/rollback/`; roll back 2 Dec before 1 Dec)

## Tests (last run)
- Database (PGlite): 87/87 — `SCHEMA_JSON=<schema export> PGLITE_DIR=<pglite folder> node --test supabase/tests/backend.test.mjs`
- Storefront (jsdom): 126/126 — `node --test storefront-tests/run-tests.mjs`
- Others unchanged: policies+PWA 6, staff 10, env 8, Razorpay 10, SMS 8 (needs SW_DIR), notifications 3, vitest 30

## Blockers / needs the owner
- Razorpay **test** keys on QA to test a real (test-mode) payment end to end.
- Decision: Zone Admin build (see ZONE_INVENTORY_ARCHITECTURE.md, ADMIN_PERMISSION_MATRIX.md).

## Exact next action
Deploy `payment-ops` to QA from `supabase/functions/payment-ops/` (index.ts + razorpay.ts), then stage 6.
