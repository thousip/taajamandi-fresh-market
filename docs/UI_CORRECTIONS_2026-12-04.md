# UI corrections and UX improvements (4 Dec 2026)

Branch `feature/instant-advance-delivery`. QA only. Production (tajjamandi.in) and `main` are unchanged.

| # | Correction | What changed | Files |
|---|---|---|---|
| 1 | Header cleanup | Admin and Deliveries buttons removed from the customer header. On phones the header shows only the logo (Basket and Account live in the bottom bar); on desktop, where there is no bottom bar, Account and Basket stay in the header. Staff open their tools from **Account → Staff tools** (Admin, Zone admin, My deliveries). The packer site `/packer` is unchanged. | index.html, public/js/store.js, public/js/ui.js, public/css/storefront.css |
| 2 | Free gift popup | The browser alert is replaced by a branded modal: bouncing TaajaMandi leaf logo, opening gift box, sparkles, smooth entrance and exit, "Your free gift has been added!", "Continue shopping". Closes with the button, Escape or a tap outside. CSS only (no animation library); motion is switched off for reduced-motion users. | public/js/ui.js, public/js/extras.js, public/css/storefront.css |
| 3 | One delivery zone | QA now has one zone, "Main delivery zone", with eight areas: BHEL, RC Puram, MIG, Old Lingampally, New Lingampally, Lingampally, Kistareddypet, Beeramguda. The other zones were switched off, not deleted; fees (₹30, free from ₹249) and past orders are unchanged. Admin → Settings shows one zone card with an editable name, add and remove area chips, and "Map boundary: not set up yet". The draw-boundary button is disabled. Who can order is still decided only by the existing GPS check. Checkout picks the single zone automatically and lists its areas. A Super Admin can combine zones again with `admin_merge_delivery_zones` (refuses if fees, slots or Zone Admins differ). | supabase/migrations/20261204100000_merge_delivery_zones.sql (+ rollback), supabase/functions/admin-ops (v32), public/js/admin.js, public/js/admin-extra.js, public/js/store.js |
| 4 | Gift checkout button | Root cause: the button was created with the fixed text "Place COD order" and was only relabelled when a payment option changed. With a gift there is only one option, so it never changed. The label now comes from the payment method the basket requires and is refreshed with the checkout state. With a gift it says **Continue to payment**, and the client always sends online payment. Removing the gift brings back the COD choice and the "Place COD order" label. Also fixed: choosing a delivery area could re-enable ordering when a gift was chosen but online payment was unavailable. | public/js/store.js |
| 5 | Start-up loader | Branded screen: leaf logo with a rotating ring and gentle pulse, wordmark, "Bringing freshness to your doorstep…", fade into the homepage. Skeletons stay hidden behind it. After 10 seconds, or if the start fails, the spinner stops and **Try again** / **Continue to the store** appear. | index.html, public/js/store.js, public/js/app.js |

## Testing
- Automated (all run 4 Dec 2026):
  - database 95;
  - storefront 136;
  - policies and PWA 6;
  - staff 10;
  - env-config 8;
  - Razorpay 10;
  - notifications 3;
  - SMS 8;
  - vitest 30.
  - Total: **306 passed, 0 failed**.
- New tests:
  - header and staff tools;
  - gift modal (no alert);
  - gift checkout label, including after removal;
  - loader error state with Try again;
  - single zone at checkout;
  - admin zone card (areas, boundary not set, no extra zones);
  - combining zones (database: Super Admin only, fees or slots block it, orders untouched).
- Browser checks on the local QA build:
  - phone width: logo-only header, bottom bar, branded loader, then products, with no skeletons left;
  - gift modal appears and closes;
  - at 1280 px: Account and Basket in the header, no bottom bar;
  - no console errors.

## Remaining
- Not checked with a signed-in account in the browser: the real gift selection, checkout and Admin zone card. Automated tests cover them.
- Production still has seven separate zones. After release approval, open Admin → Settings → **Combine into one zone** (Super Admin), or ask me to run it.
- Drawing a map boundary is not built. Only the placeholder exists, and nothing about eligibility changed.
