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

## 5. Staff website (`taajamandi.vercel.app`)
The staff apps live at `/staff.html` in the **same** Vercel project as the customer site, and `taajamandi.vercel.app` is that project's own domain. A second Vercel project from the same repo would build the same files. To make it a real separation:
- its build must serve only the staff page;
- its environment variables must point at production;
- `taajamandi.vercel.app` can't move to it, because Vercel names that domain after the existing project. The staff site would get a new name, such as `taajamandi-staff.vercel.app`, or a subdomain like `staff.tajjamandi.in`.

That is a domain and naming decision for the owner, so the project was **not created** tonight (see OWNER_ACTIONS_REQUIRED). Nothing about the current staff page changed.
