# Customer storefront fixes (5 Dec 2026)

Branch `feature/instant-advance-delivery` (commits 38b1c32 and 36aa225). Verified on QA. Production: see PRODUCTION_RELEASE_REPORT.md.

## 1. Six primary categories
**Why it was wrong:**
- The homepage built its category row from every category that had products, then added Saved, Milk and Meat.
- That produced a variable number of tiles in a horizontally scrolling row: Instant, Vegetables, Leafy greens, Fruits, Exotic, Herbs, Saved, Milk, Meat.
- On a phone you had to swipe to find them.

**Fix:**
- `renderCategories` now draws exactly six tiles in a fixed order: Instant, Veggies, Fruits, Exotics, Milk, Meat.
- Layout: CSS grid, 3 × 2 on phones and one row of six from 768 px. There is no horizontal scrolling.
- Data sources:
  - Veggies, Fruits and Exotics are the existing category records (`veg`, `fruit`, `exotic`);
  - Instant lists only products with Instant enabled and stock today (unchanged rule);
  - Milk and Meat are the existing "Coming soon" pages.
- A category with no products shows "Coming soon" and opens a clear empty page.
- Leafy greens and Herbs stay reachable through a small "More:" row under the grid. Saved items are under Account.
- New route `/exotics`. No categories or products were created or changed. Admin category management is unchanged.
- The Instant tile uses a product photo that no other tile shows.

## 2. Delivery choice in the basket
**Why it was missing:**
- The basket only *showed* the mode of a line, as a label.
- A switch appeared only when a line became impossible (for example Instant stock ran out), or for old lines with no mode.
- So a customer could not simply change Instant to Advance, or back.

**Fix:** every line now has an **Instant | Advance** switch.
- The option that is not possible for that size is disabled, and its tooltip gives the reason (for example "Instant delivery is not offered for this product").
- Switching moves only that line and keeps its quantity.
- If the same size already exists in the other mode, the two lines are combined, up to the 50 limit, so no duplicate line is created.
- Groups:
  - "Instant delivery · Today · 2–3 hours";
  - "Advance booking · From <earliest date> · pick the date at checkout".
- Each group shows its own subtotal. There is one combined total, and one delivery fee for the whole checkout.
- Lines and modes survive a refresh (guest basket in local storage) and a sign-in (`cart_items.delivery_mode`).
- The server re-checks everything at checkout:
  - mode allowed;
  - Instant stock (atomic reservation);
  - Advance booking limit;
  - prices and total.

## 3. Mixed basket checkout
Unchanged architecture from 1 Dec, already tested. A mixed basket makes one checkout group with:
- an Instant child order and an Advance child order;
- one delivery fee;
- one payment;
- separate tracking.

## Files changed
- `public/js/store.js`, `public/js/ui.js`, `public/js/app.js`, `index.html`, `public/css/storefront.css`.
- Tests: `storefront-tests/run-tests.mjs`.
