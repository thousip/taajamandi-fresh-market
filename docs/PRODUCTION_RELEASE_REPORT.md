# Production release report (5 Dec 2026)

**Status: PARTLY RELEASED. Stopped safely, waiting for a decision from the owner.**

Production Supabase `qebdpjzhbqzjbvjqeztl`. Website tajjamandi.in is still on `main` 162ab0f and is unchanged.

## Done in production
1. **Checks before release:**
   - production schema compared with QA: every function, column, policy and trigger matched QA's state before these migrations (no drift);
   - production Edge Functions match `main`.
2. **Backup:** the production project is on the Supabase free plan (no downloadable backups). So before any change:
   - the tables the migrations touch were exported (orders, order lines, payments, carts, basket lines, bulk offers, settings, zones, slots, stock);
   - every table was fingerprinted.
   - Location: `Desktop\taajamandi-backups\prod-before-release-2026-12-02\` (outside the repository; it contains customer data, so keep it private).
   - The pre-release schema is in `supabase/rollback/*.sql`.
3. **Migrations applied to production:**
   - `instant_advance_checkout` (basket delivery modes, checkout groups, group payments, Advance bookings);
   - `auto_confirm_bargain_orders` (auto-confirmation ON, booking limits, prepaid bulk orders, dry-run notification log);
   - `hot_path_indexes`.
4. **Checks after the migrations:**
   - every table without a new column has exactly the same content fingerprint as before;
   - row counts are unchanged everywhere except one new setting, `auto_confirm_orders` = on;
   - no order was modified (latest order update is still 28 Nov);
   - security advisor: no new issues;
   - live site loads (200);
   - `create-order`, `payment-ops` and `admin-ops` refuse unsigned calls (401).
5. **Compatibility:** the current live website and functions keep working with these migrations. Old basket lines have no delivery mode, which is supported, and checkout uses the same functions.

## Not done: why it stopped
- The next migration, `zone_admins` (Zone Admin, built 3 Dec), was **refused by the safety check**. Zone Admin is not part of this task's approved scope.
- The website and function code on the branch also contain that unapproved work: Zone Admin screens, and the 4 Dec UI corrections (header, gift popup, loader, single-zone tools).
- So deploying the functions and merging to `main` would release more than this task approved. I stopped rather than work around the check.

## What is needed to finish (choose one)
- **A. Release the whole branch.** The owner explicitly approves Zone Admin and the 4 Dec UI corrections for production too. Then:
  1. apply `zone_admins` and `merge_delivery_zones`;
  2. deploy `create-order`, `payment-ops` (with methods) and `admin-ops`;
  3. fast-forward `main` to the branch (Vercel deploys tajjamandi.in);
  4. run the smoke tests.
  - Nobody becomes a Zone Admin, and production zones are not combined, unless the owner does it in Admin.
- **B. Scoped release only.** I prepare a release branch without Zone Admin and the zone-combining tools, re-test it, then deploy the functions and that branch.

## Rollback
- Website: redeploy the previous Vercel production deployment (`main` 162ab0f).
- Database: `supabase/rollback/20261202100000_*` then `20261201100000_*`. These refuse while checkout groups or bulk orders exist.
- Indexes: drop them (see `supabase/rollback/20261202110000_hot_path_indexes_rollback.sql`).

## Customer payment test (after the release is finished)
1. On tajjamandi.in, sign in and add one Instant item and one Advance item (use the switch in the basket).
2. Checkout: share GPS, choose the area, pick an Advance date, choose **Pay online** (the methods listed come from your Razorpay account), and pay a small amount.
3. Expected:
   - one payment;
   - the confirmation shows two orders;
   - both show "paid" in My orders;
   - Admin shows them as confirmed (Instant) and confirmed or "Awaiting stock" (Advance);
   - the Razorpay dashboard shows one captured payment.
4. Refund it from Razorpay if it was only a test; the refund webhook marks both orders refunded.
5. Do not claim payments work until this has been done.
