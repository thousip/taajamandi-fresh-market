# Production release report (5 Dec 2026)

**Status: RELEASED. The whole branch `feature/instant-advance-delivery` is live on tajjamandi.in, as approved by the owner.**

- Production Supabase: `qebdpjzhbqzjbvjqeztl`.
- `main` was fast-forwarded 162ab0f → ee56320 (no force push).
- Vercel production deployment: `dpl_am4DGt7nq8JhmGHLYwSjJ9LCuV2h`.

## Approvals
- First, the storefront, basket and payment fixes were approved for release.
- The Zone Admin migration was then refused by the safety check as outside that scope, and the release paused.
- The owner then approved **"Release whole branch"**. That includes:
  - Instant + Advance checkout;
  - auto-confirmation;
  - prepaid bulk orders;
  - Zone Admin;
  - the 4 Dec UI corrections;
  - the zone-combining tool;
  - the 5 Dec storefront and payment fixes.

## Checks before release
- **Schema:** production schema compared with QA. Every function, column, policy and trigger matched QA's state before these migrations (no drift). Production Edge Functions matched `main`.
- **Backup:** production is on the Supabase free plan, with no downloadable backups. So before any change:
  - the affected tables were exported (orders, order lines, payments, carts, basket lines, bulk offers, settings, zones, slots, stock);
  - every table was fingerprinted.
  - Location: `Desktop\taajamandi-backups\prod-before-release-2026-12-02\`, outside the repository. It contains customer data, so keep it private.
  - The pre-release schema is in `supabase/rollback/*.sql`.
- **Tests:** all 311 automated tests passed (database 95, storefront 140, policies and PWA 6, staff 10, env 8, Razorpay 11, notifications 3, SMS 8, vitest 30).

## What was released
**Database migrations (in this order):**
1. `instant_advance_checkout`
2. `auto_confirm_bargain_orders` (auto-confirmation ON)
3. `hot_path_indexes`
4. `zone_admins` (nobody assigned)
5. `merge_delivery_zones` (function only; production's 7 zones were NOT combined)

**Edge Functions:**

| Function | Production version | Note |
|---|---|---|
| `create-order` | v15 | group and bulk modes |
| `payment-ops` | v9 | group payments, payment methods from Razorpay; bundle identical to QA v30 |
| `admin-ops` | v13 | allocation, Zone Admin, combine zones; bundle identical to QA v32 |

`razorpay-webhook`, Razorpay secrets and every other production setting are unchanged.

## Checks after release
- **Data:**
  - every table without a new column has exactly the same content fingerprint as before;
  - row counts are unchanged except one new setting (`auto_confirm_orders` = on);
  - no order was modified (11 orders).
- **Security:**
  - the advisor shows no new issues;
  - every new write function can only be called by the server (service role);
  - Zone Admin and price-request tables are read-only for signed-in users and closed to anonymous users;
  - nobody is a Zone Admin.
- **Function access:** `create-order`, `payment-ops` and `admin-ops` refuse calls without a sign-in (401).

## Smoke tests on tajjamandi.in (no sign-in, no orders, no payments)
- Site serves commit ee56320 with environment `production` (project `qebdpjzhbqzjbvjqeztl`). Live about 40 s after the push.
- Pages return 200 in 0.6–1.4 s: `/`, `/instant`, `/vegetables`, `/fruits`, `/exotics`, `/milk`, `/meat`, `/staff.html`, `/packer`.
- **Homepage at phone width (375 px):**
  - exactly six tiles: Instant (132 today), Veggies (38), Fruits (58), Exotics (20), Milk and Meat (Coming soon);
  - two rows, no horizontal overflow;
  - "More: Leafy greens, Herbs & more";
  - header shows only the logo, with the bottom bar below;
  - no Admin button in the header;
  - start-up screen cleared;
  - 133 products, 7 delivery areas;
  - no console errors.
- **Guest basket** (this browser only, emptied afterwards): an Instant line switched to Advance kept its quantity. The basket showed "Advance booking · From Thursday, 3 December · pick the date at checkout", delivery ₹30, total ₹70.

## Not verified
- **A real payment in production.** Not done, as instructed; the owner will place an original customer order.
- **Signed-in checkout in production.** Not done, to avoid creating orders. Covered by automated tests and QA.
- **Production zones.** Still 7 separate active zones. Checkout asks the customer to choose one, as before. To make it one zone, a Super Admin uses Admin → Settings → Combine into one zone.

## Rollback
- **Website:** in Vercel, promote the previous production deployment (`taajamandi-m020mu361`, commit 162ab0f).
- **Functions:** redeploy from `main@162ab0f`:
  - `create-order` (v14 code);
  - `payment-ops` (v8 code);
  - `admin-ops` (v12 code).
- **Database:** rollback files in `supabase/rollback/`, newest first. Each refuses while it would lose data (assigned Zone Admins, checkout groups, bulk orders).

## Customer payment test (please do this now)
1. On tajjamandi.in (phone), sign in.
2. Add one item with **Instant** and one with **Advance**; use the switch on each basket line.
3. Checkout:
   1. Share GPS location and choose your area.
   2. Pick an Advance date.
   3. Choose **Pay online now**. The methods listed after it come from your Razorpay account.
   4. Pay a small amount.
4. Expected:
   - one Razorpay payment;
   - the confirmation shows two orders;
   - My orders shows both as paid;
   - Admin → Orders shows Instant confirmed and Advance confirmed (or "Awaiting stock" if that size is out of stock);
   - the Razorpay dashboard shows one captured payment.
5. If it was only a test, refund it in Razorpay. The refund webhook marks both orders refunded.
6. Also try one **Cash on Delivery** order. It should be confirmed automatically.
7. Until step 4 has been seen working, do not treat online payments as verified.
