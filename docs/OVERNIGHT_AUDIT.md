# Overnight audit — 28 Nov 2026

Branch `overnight/2026-11-28-platform`, started from `launch/final-completion` @ `b67475f`. Production (`main` @ `664edf7`) and the
production database were only **read**. Nothing on this branch is live.

## 1. Existing architecture (verified by reading the code and the databases)

| Part | What it is |
|---|---|
| Customer site | Static `index.html` and plain scripts in `public/js` (`rules.js` → `store.js` → `admin.js` → `extras.js` → `admin-extra.js` → `app.js`). Vercel project `taajamandi` (team toxic-6dab). Served on `tajjamandi.in` and `taajamandi.vercel.app`. |
| Staff site | `public/staff.html` (packer and rider apps), same Vercel project, at `/staff.html`. The React app in `src/` is not served except as a build artefact. |
| Admin | Drawer inside the storefront (`admin.js`, `admin-extra.js`), visible to the `admin` and `manager` roles. |
| Database | Supabase: production `qebdpjzhbqzjbvjqeztl`, QA `tcdpbutitfrtunarhxhz`. 43 public tables (44 in QA after tonight), all with row-level security. Writes that matter go through `SECURITY DEFINER` functions that check the role themselves. |
| Edge Functions | `create-order`, `admin-ops`, `packer-ops`, `delivery-update`, `payment-ops`, `razorpay-webhook`, `membership-ops`, `catalogue-availability`, `staff-admin` (retired, returns 410), `send-sms-otp` (QA only, not wired to Auth). |
| Environments | `scripts/write-env-config.mjs` picks the database at build time: production builds use production; previews and local builds use QA. A preview build with production values fails. |
| Tests | PGlite database tests (`supabase/tests/backend.test.mjs`), jsdom storefront tests, staff tests, Razorpay helper tests, SMS hook tests, vitest, env-config tests. |

## 2. Existing features (already working before tonight)
- **Catalogue and shopping:** catalogue with sizes and units, search, categories, product details, and a guest and account basket with a server-side merge.
- **Checkout:** GPS delivery-area check, booking rules (same-day or advance), delivery slots with capacity, and a delivery fee of ₹30 below ₹249.
- **Pricing and offers:** coupons, ₹1 deals, free gifts and free item offers, all priced on the server.
- **Payments:** Razorpay online payment with verification and expiry; cash on delivery.
- **Memberships:** activated only by the webhook.
- **Operations:**
  - an order lifecycle with an audit log;
  - a packer queue (paid or cash-on-delivery orders only) and a packing checklist;
  - rider accept, decline, pick-up and deliver;
  - bargain requests with counter-offers;
  - staff invitations and role changes (admins only, audited);
  - per-size availability;
  - suppliers and purchase orders;
  - support tickets, favourites, reports, and a PWA.
- **Accounts:** email and password login, plus phone OTP through Supabase. The SMS hook is built but not connected.

## 3. Missing (before tonight) → what was done

| Requested | Before | Tonight |
|---|---|---|
| 3D storefront from the reference | Plain green theme | Sage, cream and burgundy 3D theme, three.js hero, 3D product stages (§4) |
| Category pages, Milk and Meat "coming soon" | Category chips only | `/vegetables`, `/fruits`, `/leafy-greens`, `/herbs`, `/milk`, `/meat`; Milk and Meat can't be ordered |
| Stock control with reservation | Stock table existed, but checkout did not reserve (supplier next-day model) | Opt-in **Track stock** per size, with atomic reservation at checkout |
| Instant and next-day switches | None | Per product, independent, enforced at checkout |
| Low-stock warning | None | Threshold per size; "Only N left" on cards |
| Bargain master switch | None | Global and per-product switches, enforced on the server |
| Rider batch (20) and self-pickup (10) | One order at a time; an existing assignment was silently replaced | Batch function, all-or-nothing, refuses duplicates, audited |
| Offer dates and COD rules | Free item offers were online-only with no dates | Optional start and end dates, plus "allow COD" per offer |
| Owner role and MFA | Not present (roles: admin, manager, packer, delivery) | **Not built:** needs an auth-model decision (see OWNER_ACTIONS_REQUIRED) |
| Separate staff Vercel project | Staff app is `/staff.html` in the same project | **Not created:** see DEPLOYMENT_GUIDE §5 |
| SMS OTP | Hook built 24 Nov | Kept on Supabase Auth; responses no longer reveal accounts; `.env.example` added |

## 4. Bugs found
1. **The single-order assignment silently replaced an active assignment** (`admin-ops assign_delivery` upserts on `order_id`). The new batch path refuses this. The old single path is unchanged so the current admin screen keeps working; tightening it is recommended.
2. **Cancelling an online order whose payment expired did not release reserved stock** (`expire_unpaid_online_order`). It was harmless before tonight because nothing reserved stock. The new trigger releases reservations on every cancel path.
3. **Phone sign-in revealed whether a number had an account.** Fixed on the website. Supabase's API itself still differs (see SECURITY_AUDIT M-2).
4. **The theme colour in the manifest and the page would have drifted after the redesign.** The test now compares them instead of a fixed colour.
5. **The reference theme labels every checkout option "CASH ON DELIVERY".** That would be wrong now there are online payment and delivery-type options, so it was not ported.

## 5. Security problems
See `SECURITY_AUDIT.md`. No secrets were found in tracked files or git history. There are no critical findings.

## 6. Database changes required
One migration: `supabase/migrations/20261128100000_inventory_delivery_controls.sql`, with a rollback that refuses to run while switches are in use.
- **Applied to QA** on 28 Nov.
- **Not applied to production.**

Every switch defaults to today's behaviour.

## 7. Frontend changes
`index.html` (theme link, hero stage, meta), `public/css/storefront-3d.css`, `public/js/hero3d.js`, `public/js/store.js`, `public/js/app.js`, `public/js/admin-extra.js`, `public/manifest.webmanifest`. The site works before **and** after the migration: new data is optional.

## 8. Backend changes
- The migration above.
- `admin-ops` gains the `assign_delivery_batch` action (QA version 28; production not deployed).
- `vercel.json` (security headers only).

## 9. Risks and dependencies
- **Stock tracking.** Turning on **Track stock** for a size whose on-hand count isn't real will make checkout refuse orders. The setting is off by default, and the admin screen asks for confirmation.
- **Delivery-mode check timing.** The check runs when the checkout transaction commits, so its error arrives as a checkout failure message. Tested on PGlite, and on QA’s real schema with a rolled-back SQL test (next-day off was refused; 2 in stock reserved both, a further order was refused). Not yet tried end to end through the `create-order` function by a signed-in QA customer.
- **3D hero size.** It loads about 600 KB of three.js from jsDelivr after the page is idle. It's skipped for reduced motion, data saver and devices without WebGL.
- **Load testing.** It couldn't go above 500 simulated users from one PC (see PERFORMANCE report).
