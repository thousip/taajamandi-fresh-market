# TaajaMandi customer redesign — December 2026

**Branch:** `redesign/2026-12-customer-ui`, built on `overnight/2026-11-28-platform`, which matches production `main` (`05ca593`) plus documentation commits.

**Scope:** frontend only. The production HTML/JS architecture is kept: `index.html` plus plain scripts in `public/js`. Nothing changes in the database, RLS, Edge Functions, secrets or environment configuration.

**Not deployed to production.** The Vercel preview of this branch uses the QA database.

## Design direction
- **Palette:** deep forest green `#1F3D2B` on warm cream `#F6F0E2`. Fresh lime `#B9D84A` is used only as a small accent on dark green. Produce accents (tomato `#B4412D`, turmeric `#B9791A`) are kept for prices, offers and status.
- **Type:** Fraunces for headings, Inter for text, 16 px body text on phones.
- **Photography first:** real catalogue photos on product cards, category tiles, banners and product pages. Products without a photo show a monogram tile, not an emoji.
- **Removed:**
  - the 3D "Today's harvest" hero and its three.js script;
  - the "Why shop here" block;
  - all emoji icons;
  - glass effects;
  - gradient-heavy cards;
  - floating decorative shapes.
- **Icons:** one SVG set (Lucide style, inline sprite in `index.html`). Icon-only buttons have labels.
- **Motion:** opacity and transform only, short durations, and `prefers-reduced-motion` turns it all off. It covers:
  - banner and page transitions;
  - card press and hover;
  - quick-add feedback (toast, basket bump);
  - skeleton loading;
  - a subtle scroll reveal.
- **Accessibility:**
  - 44 px touch targets;
  - visible focus rings;
  - a skip link;
  - Escape closes dialogs and focus returns to the opener;
  - 4.5:1 text contrast.

## What changed for customers

| Area | Now |
|---|---|
| Header | Logo, location, search, and account/basket icons. On desktop it is one row with Shop, Offers, Membership and Help. On phones, a bottom nav (Home, Categories, Basket, Account), and the location row collapses after scrolling. |
| Banner | Cinematic banner: admin banners as before, otherwise a composed banner of real product photos with TaajaMandi's own message. |
| Categories | Photo tiles right under the banner (real product photos from each category, with item counts). Milk and Meat are illustrated "Coming soon" tiles. "Saved" appears when signed in. |
| Category pages | `/vegetables`, `/fruits`, `/leafy-greens`, `/herbs`, `/category/<slug>` (for example Exotic) and `/saved`. Each has a hero with the category photo and product count, search within the category, sorting (featured, price either way, name), and filters (in stock, same-day delivery). Back/forward works. |
| Product cards | 4:3 photo, name, Telugu name, size, one delivery line, "Bulk price" label on the photo, price and MRP. Single-size products have **Add**, which turns into a quantity stepper; multi-size products have **Choose size**. |
| Product detail | Large photo (sheet on phones, two columns on desktop), category, name, price, sizes, quantity, add to basket, product information, bulk-price panel, Save, and "More from this category" photo cards. |
| Offers | Photo offer cards (same deals and rules as before). |
| Profile | Full page at `/account`, replacing the small popup:<br>• profile header;<br>• edit profile (name and mobile; same `profiles` update as before);<br>• saved addresses;<br>• my orders;<br>• my bargains;<br>• saved items;<br>• membership;<br>• customer support;<br>• change password (secure email link);<br>• sign out. |
| Orders | Same list and actions, plus a tracking line: placed, confirmed, packed, on the way, delivered. |
| Basket, checkout, sign-in, membership, support | Restyled. The same functions, rules and server calls. |

Business logic (cart, pricing, delivery fee, booking dates, checkout, payments, coupons, free items, memberships, bargains), admin and staff screens are unchanged.

## Changed files
- `index.html`: new header, home sections, category and profile views, bottom nav, SVG icon sprite and fonts. The base styles moved into `<head>`. The 3D hero and the "Why shop here" block are removed.
- `public/css/storefront.css` (new): the design system. Replaces `public/css/storefront-3d.css` (deleted).
- `public/js/ui.js` (new):
  - views and routing for the home, category and profile pages;
  - category page tools (search, sort, filters);
  - the profile page and its edit form;
  - order tracking;
  - toast, skeletons and scroll reveal;
  - dialog focus handling;
  - navigation.
- `public/js/store.js`: render functions only:
  - category tiles and routes;
  - product cards and quick add;
  - product detail;
  - account icon, with the profile page instead of the popup;
  - basket lines and the empty state;
  - order confirmation mark;
  - no emoji.
- `public/js/extras.js`: offers, banner fallback, favourites, recently viewed and related products as photo cards; membership band; Help button icon. The old account-popup injection is removed.
- `public/js/app.js`: tile clicks, `/account` and category routing on load and back/forward.
- `public/js/hero3d.js`: deleted.
- `public/manifest.webmanifest`: theme colour.
- `storefront-tests/run-tests.mjs`: tests updated for the new markup, plus 6 new tests (category page tools, quick add and toast, profile edit and validation, order tracking, no emoji, hero removed).
- `supabase/tests/backend.test.mjs`: one test pinned to a fixed date. It used the real clock and failed from 1 Dec, unrelated to the redesign.

## Test results (1 Dec 2026)

| Suite | Result |
|---|---|
| Storefront (jsdom) | 117/117 |
| Policies and PWA | 6/6 |
| Staff app | 10/10 |
| Database (PGlite) | 61/61 |
| env-config | 8/8 |
| Razorpay helpers | 10/10 |
| SMS hook (mocked) | 8/8 |
| vitest | 30/30 |
| **Total** | **250 passed, 0 failed** |

**Browser checks** on the QA build at 375 × 812 (phone) and 1366 × 860 (desktop):
- home;
- products;
- category page with search, sort and filters;
- product detail on desktop and as a phone sheet;
- profile page, using a signed-in QA account (only viewed, nothing saved);
- orders with tracking;
- sign-in.

No console errors and no horizontal scrolling. Screenshots are in this folder; on the profile screenshot the account's email is replaced on screen.

## Previewing
- **Vercel preview:** every push to `redesign/2026-12-customer-ui` builds a preview on the QA database. It shows the red QA banner and needs Vercel sign-in.
- **Local:**
  1. Run `npm run build`, or `node scripts/write-env-config.mjs`, which writes the QA config.
  2. Serve the repo root with any static server that falls back to `index.html`. The project's `.claude/launch.json` "taaja-qa-static" does this.
  3. Open `http://localhost:4173`.

## Notes for the owner
- **Photo resolution:** the catalogue photos are 242 × 148 px. They look good on cards, but large views (product page, banner) would be sharper with photos of at least 1000 px. Upload larger versions in Admin → Products whenever convenient. No code change is needed.
- **Release:** production needs your approval. It's a website-only release: merge into `main`, with no database or function changes.
