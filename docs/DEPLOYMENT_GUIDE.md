# Deployment guide — overnight release (28 Nov 2026)

**Branch:** `overnight/2026-11-28-platform` (pushed; **not merged**). It contains, on top of `main` (`664edf7`):
- `b67475f`: phone OTP delivery hook (from 24 Nov, also unmerged);
- `5349159`: inventory and delivery controls migration and tests;
- `5afae44`: storefront redesign and admin controls;
- tonight's last commit: security headers, reports, load-test script, `.env.example`, and the generic OTP message.

## Stages

| Stage | Status |
|---|---|
| A. Local tests | Done: 243/243 (TEST_REPORT) |
| B. QA database and functions | Done: migration `inventory_delivery_controls` applied to QA; `admin-ops` v28 on QA; `send-sms-otp` on QA (24 Nov, no secrets) |
| C. Vercel preview (uses QA) | Done: `taajamandi-p1eg0uzq0-toxic-6dab.vercel.app` for `5afae44`; a newer preview builds for the final commit |
| D. Production | **Prepared, not done.** Needs the owner's approval for each step below |

## 1. Before production
1. **Back up production** with the owner's `run-database-backup.ps1` (DISASTER_RECOVERY). Note the folder name.
2. **Review the preview while signed in as the QA admin:**
   - Stock & delivery tab;
   - Rider batches tab;
   - free item offer dates;
   - phone at 375 px width;
   - the Milk page.
3. **Optional concurrency proof on QA.** Two `psql` sessions, each running `begin; select public.create_order_from_cart(...)` for the last unit of a tracked size. The second session waits, then fails with "out of stock" when the first commits. Roll both back afterwards.

## 2. Production, in this order (database → functions → website)
1. **Database:** apply `supabase/migrations/20261128100000_inventory_delivery_controls.sql` to `qebdpjzhbqzjbvjqeztl`, the same file as QA. Every switch defaults to today's behaviour, so customers see no change until an admin turns one. Rollback: `supabase/rollback/20261128100000_inventory_delivery_controls_rollback.sql`. It refuses while stock is reserved or switches are in use.
2. **Function:** deploy `supabase/functions/admin-ops` to production, the same file as QA v28.
3. **Website:** merge `overnight/2026-11-28-platform` into `main` with a **fast-forward or merge commit**, never a force-push (the repo is connected to Lovable). Vercel builds production from `main`.
4. **Check the live site:**
   - production banner absent;
   - 135 products load;
   - `/vegetables` works;
   - Milk shows coming soon;
   - no console errors;
   - response headers include `X-Content-Type-Options`.
5. **Rollback the website:** promote the previous production deployment in Vercel. The database stays compatible: the old site ignores the new columns.

The website is safe to deploy **before** the migration: it reads the new data only when it exists, and the admin tabs say "database update needed". Deploying in the order above is still recommended.

## 3. Not included and not enabled
- Phone OTP: the hook and Phone provider stay off (SMS_OTP_SETUP).
- Live payments: no change tonight.
- Milk and Meat: display only.
- The separate staff project (§5).

## 4. Settings to review after release
- **Stock & delivery:** decide which sizes to **Track stock** (only where the on-hand count is real), set low-stock levels, and switch instant or next-day per product.
- **Bargain:** the global switch is ON (as today).
- **Free item offers:** add dates if wanted; COD stays off unless ticked.

## 5. Staff website — taajamandi-staff.vercel.app (created 28 Nov 2026, owner decision)
- **Vercel project:** `taajamandi-staff` (`prj_10uajS7WuzYF8tUdNsaG5IFlpp9n`). It's linked to the same GitHub repo and builds `main`, like the customer project.
- **Build variables:** production uses the production database with its publishable key; previews and development use QA. Only the two public variables are set; no database or service keys.
- **Staff only on this address:** `vercel.json` sends every path on `taajamandi-staff.vercel.app` to `/staff.html`, so the customer storefront doesn't open there.
- **Production host list:** `scripts/write-env-config.mjs` lists the staff address in `PRODUCTION_HOSTS`, which allows the production build to run on it.
- **Unchanged:** `tajjamandi.in/staff.html` and `taajamandi.vercel.app/staff.html` keep working. Nothing moved.
- **Owner action:** add `https://taajamandi-staff.vercel.app/staff.html` to Supabase → Auth → URL Configuration → Redirect URLs (production), so staff password-reset emails work from the new address.
