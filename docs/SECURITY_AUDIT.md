# Security audit — 28 Nov 2026

**Scope:**
- the git repository (tracked files and all history);
- the production and QA databases (read-only checks plus the Supabase security advisor);
- the Edge Functions;
- the storefront and staff code;
- the Vercel response headers on a preview;
- dependencies (`npm audit` run on a lockfile generated from `package.json`).

**What wasn't done:**
- no attack traffic was sent to production;
- no secrets were printed or rotated;
- nothing on production was changed.

"Verified" means it was checked tonight. "Recommendation" means it wasn't changed.

## Summary

| Severity | Count | Items |
|---|---|---|
| Critical | 0 | — |
| High | 1 | H-1 no owner tier or MFA for the admin role |
| Medium | 4 | M-1 leaked-password protection off; M-2 phone sign-in API reveals unknown numbers; M-3 no content security policy; M-4 single assignment silently replaces an active one |
| Low | 4 | L-1 `zod` advisory; L-2 `vite` advisory (dev only); L-3 `cart_merges` RLS with no policy (intended); L-4 public anon publishable key in the repo (intended) |
| Info | 3 | I-1 functions callable by signed-in users check roles inside; I-2 public image buckets; I-3 CORS `*` on Edge Functions |

## Verified findings

**Secrets: none exposed (verified).** These were scanned across every tracked file and the full `git log --all -p`:
- Razorpay live and test keys;
- Supabase secret and service keys;
- JWTs;
- webhook secrets;
- AWS and GitHub tokens;
- private keys;
- database URLs with passwords.

There were zero matches. No `.env` files or source maps are tracked. The only key in the repo is the Supabase **publishable** key (in `scripts/write-env-config.mjs` and `src/lib/supabase-public-config.ts`), which is public by design and protected by RLS. Two older notes, from 20 Nov:
- live Razorpay keys were once pasted into chat, not the repo, and the owner was told to regenerate them;
- QA still holds live Razorpay keys (owner action).

**H-1: no owner tier and no MFA (verified).** Roles are `admin`, `manager`, `packer_staff`, `delivery_staff` and `customer`. Any admin can invite or remove staff. No database path can grant `admin`; that can only be done in SQL by the owner. There's no owner tier above admin and no MFA requirement. Recommendation:
- add an `owner` role, checked inside every staff-role function;
- require Supabase MFA (TOTP) for owner and admin sessions, checking `aal2` in `admin-ops`.

This changes how the owner signs in, so it needs the owner's decision (see OWNER_ACTIONS_REQUIRED).

**M-1: leaked-password protection is off (verified by the advisor, production and QA).** Turn it on in Supabase → Auth → Passwords. It's a dashboard setting, and it's the owner's to change.

**M-2: phone OTP account enumeration (verified).** The website now shows the same message, and the same next step, whether or not a number has an account. Supabase's own `/auth/v1/otp` still answers differently for unknown numbers when `shouldCreateUser` is false. Supabase's built-in SMS rate limits apply. Recommendation: keep "Confirm phone" on and set a low SMS-per-hour limit in Auth → Rate Limits before enabling phone login.

**M-3: no content security policy (verified on the preview).** Tonight's `vercel.json` adds `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY` and `Permissions-Policy` (geolocation only for this site). A content security policy isn't added yet: the page loads scripts from esm.sh, jsDelivr and Razorpay, and fonts from Google, and a wrong policy would break checkout. Recommendation: start with `Content-Security-Policy-Report-Only` on a preview, then enforce.

**M-4: single-order assignment replaces an active one (verified in `admin-ops`).** `assign_delivery` upserts on `order_id`. The new batch path (`admin_assign_delivery_batch`) refuses orders that are already assigned. **Fixed later on 28 Nov (QA `admin-ops` v29; not yet in production):** an active assignment is no longer overwritten. Moving it to another rider needs an explicit confirmation and a reason, and is audited as `delivery_reassigned`. An order already picked up can't be moved.

**L-1: `zod` 4.6.7 has a high-severity memory-exhaustion advisory.** It's used by the React app in `src/`, which is not served to customers. The fix is a major upgrade; review it separately.

**L-2: `vite` 8.4.0 has a high-severity advisory in its editor launcher on Windows.** Development server only; never shipped. Update when convenient.

**L-3: `cart_merges` has RLS with no policies.** This is intended: only the server-side merge function writes it.

**L-4: the publishable key is in the repo.** Public by design.

**I-1: functions signed-in users can call.** The advisor lists 11 (production) and 13 (QA) `SECURITY DEFINER` functions callable by signed-in users. Each was checked to verify the caller inside, using `auth.uid()` and `private.has_any_role`, for example `admin_respond_bargain` and `packer_check_item`. Admin-actor functions such as `admin_assign_delivery_batch` and `admin_update_order_status` are **not** callable by users; only the service role runs them, through `admin-ops`. Verified on QA: anonymous calls return `permission denied`.

**I-2: public image buckets.** `product-images` and `Product images` are public on purpose (catalogue photos).

**I-3: CORS on Edge Functions is `*`.** CORS is not authentication. Every function checks the Supabase JWT and the role on the server; the webhooks check signatures.

## Checks that passed
- **Row-level security:** every public table has RLS on (production and QA). New tonight: `inventory_reservations` is readable only by admin, manager and inventory staff, and no client can write to it.
- **Anonymous access to privileged functions:** no `SECURITY DEFINER` function in production is executable by `anon`. In QA, only the new `catalogue_stock()` is, and it's intentional: it returns stock only for tracked sizes, with no customer data.
- **Prices and discounts:** set only on the server. Checkout recomputes the total and refuses a different expected total. Coupons, deals, free items and memberships are validated in the database.
- **Bargain:** the customer can't set the final price, `admin_respond_bargain` checks the role, and the new switches are enforced by a trigger.
- **Stock:** reserved by a conditional `UPDATE` inside the checkout transaction, so the browser can't oversell.
- **Webhooks:** Razorpay uses an HMAC over the raw body plus an idempotent event id. The SMS hook uses Standard Webhooks signatures, a timestamp tolerance and a replay guard.
- **XSS:** the storefront escapes user and database text with `esc()` before inserting HTML. The new badges and admin screens use `esc()` for every database value.
- **Open redirects:** password recovery redirects only to `location.origin`.

## Not done (blocked or out of scope tonight)
- No penetration test against production (not permitted).
- No secret rotation (needs the owner).
- Auth settings were not changed: MFA, leaked-password protection, rate limits.
