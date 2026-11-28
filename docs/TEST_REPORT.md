# Test report — 28 Nov 2026

Every result below was run and read tonight. Mocked tests are labelled as mocked. **No real SMS, payment, order or customer data was used.**

## Baseline (before tonight's changes, same code as `b67475f`, run 24 Nov)

| Suite | Result |
|---|---|
| Database (PGlite) | 53/53 |
| Storefront (jsdom) | 103/103 |
| SMS hook (mocked MSG91) | 8/8 |
| Razorpay helpers | 10/10 |
| vitest | 30/30 |
| Policies and PWA | 6/6 |
| env-config | 8/8 |
| Staff app | not recorded in the baseline |

## Final (branch `overnight/2026-11-28-platform`)

| Suite | Command | Result |
|---|---|---|
| Database: migrations, RLS, checkout, lifecycle, stock, delivery modes, bargain, rider batch, offers, rollbacks | `SCHEMA_JSON=… PGLITE_DIR=… node --test supabase/tests/backend.test.mjs` | **61/61** |
| Storefront: catalogue, cart, checkout, auth (email and phone OTP), admin tabs, new badges, category pages, coming soon | `node --test storefront-tests/run-tests.mjs` | **110/110** |
| Policies and PWA | `node --test storefront-tests/policies.test.mjs storefront-tests/pwa.test.mjs` | **6/6** |
| Staff app (packer and rider) | `node --test staff-tests/run-tests.mjs` | **10/10** |
| SMS OTP hook, **mocked MSG91**, real Standard Webhooks library | `SW_DIR=… node --test supabase/tests/send-sms-otp.test.mjs` | **8/8** |
| Razorpay helpers (payment failure paths with fixtures) | `node --test supabase/tests/razorpay.test.mjs` | **10/10** |
| env-config (QA and production isolation) | `node --test scripts/write-env-config.test.mjs` | **8/8** |
| vitest | `npx vitest run` | **30/30** |
| **Total** | | **243 passed, 0 failed** |

## New tests tonight (17)
- **Database (8):**
  - defaults unchanged;
  - tracked stock reserved, oversell refused, released once on cancel by either path, consumed on delivery;
  - low-stock flag, and untracked quantities never published;
  - instant and next-day switches are independent;
  - bargain global and product switches;
  - rider batch: packed only, no duplicates, 20 and 10 limits, all-or-nothing, server-only, workload admin-only;
  - offer dates and COD option;
  - controls rollback.
- **Storefront (8):**
  - card badges from server data;
  - out of stock for tracked empty sizes, and older databases unchanged;
  - bargain global off;
  - Milk and Meat coming soon;
  - `/vegetables` page;
  - checkout delivery-mode guard;
  - admin Stock & delivery tab, including the "database update needed" message;
  - phone sign-in never reveals account existence.
- **PWA (1 changed):** the page and manifest theme colours must match.

## Checks on QA (real Supabase project `tcdpbutitfrtunarhxhz`)
- **Migration:** `inventory_delivery_controls` applied, and the security advisor was re-run (two expected new warnings; see SECURITY_AUDIT).
- **Anonymous access:**
  - `catalogue_stock` works;
  - `inventory_reservations` returns nothing;
  - `admin_assign_delivery_batch` and `admin_rider_workload` return `permission denied`.
- **Rolled-back SQL test on QA's real schema:**
  - next-day switched off: checkout refused with the expected message;
  - a tracked size with 2 in stock: the first order reserved 2 and the next order was refused as out of stock;
  - afterwards there were no orders, reservations or switch changes left.
- **`admin-ops`:** version 28 deployed to QA.
- **Preview:** `taajamandi-p1eg0uzq0-toxic-6dab.vercel.app` (commit `5afae44`) built READY, uses QA (`env-config.js`: environment `qa`), and `/vegetables` serves the storefront.

- **Final preview:** `taajamandi-cjzawi1ro-toxic-6dab.vercel.app` (commit `3c86b4f`, QA).
  - `/fruits` and `/staff.html` serve correctly with the new `vercel.json`.
  - The responses carry `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` and `Permissions-Policy`.
  - The site has no camera or microphone use, so `camera=()` is safe.

## Browser checks (local QA preview)
- Desktop: theme, 3D hero, 134 product cards with badges, Milk and Meat chips.
- `/milk`: shows the coming-soon page with no products.
- `/fruits`: opens the Fruits category (59 items).
- Phone width (375 px): no horizontal scroll.
- No console errors from the new code. One 404 for a static file was seen in the local static server and is not caused by this change.

## Follow-up (28 Nov, after the release)
- **Storefront: 112/112.** Two new tests:
  - admin screens show the server's own refusal reason;
  - an active rider assignment isn't overwritten, and moving it needs confirmation and a reason.
- **QA:** `admin-ops` v29.
- **Not tested:** the server-side reassign checks in `admin-ops` (a Deno function with no local test harness). They need a signed-in admin on QA.

## Not tested, and why
- **Real SMS delivery:** forbidden tonight, and there are no provider credentials.
- **Real payments:** forbidden. Failure paths are covered with mocks and fixtures.
- **Signed-in end-to-end checkout and admin clicks on QA:** they need a QA password, which isn't available to me. The same flows run in the jsdom tests against a fake client and in the SQL tests above.
- **True concurrent checkouts:** PGlite uses one connection. Atomicity comes from Postgres row locks on the conditional `UPDATE`. A two-session concurrency test on QA needs a second database connection (`psql`), which this PC doesn't have; the steps are listed in DEPLOYMENT_GUIDE §3.
- **Real Deno runtime for `send-sms-otp`:** Deno isn't installed. The function was deployed to QA on 24 Nov and refuses unsigned requests.
