# Performance audit (2 Dec 2026, QA)

**How it was measured:**
- The production storefront code (`index.html` + `public/js`), served locally against the QA database.
- The browser pane's Resource Timing; a desktop-width pane on a normal network.
- The same signed-in QA session for both "before" and "after". The "before" code was measured by temporarily stashing the change.
- A fresh browser session, a mobile viewport and a throttled network were **not** measured (see Remaining).

## Problems found and their causes
| # | Problem | Measured | Root cause |
|---|---|---|---|
| 1 | Products appear late | Catalogue ready at 5.2 s (first run), then 2.5 s and 1.5 s | Three sequential request waves. Categories and products load first; sizes and photos wait for the product list only to filter by product id (RLS already does this); availability waits too |
| 2 | Slow availability call | `catalogue-availability` Edge Function took 2.3 s in the first run | A service-role Edge Function (cold start) re-reading `product_variants.is_available`, which the public catalogue query can already read under the same RLS |
| 3 | Start-up is fully sequential | Zones, offers, session and identity start only after the catalogue | `boot()` awaited every step in turn |
| 4 | No start-up screen | Blank or partial page while loading | — |
| 5 | Foreign keys without indexes on hot paths | Supabase advisor (33 findings) | Missing indexes: product_images, cart_items, delivery_slots, orders (zone, slot+date), bargain order link, notifications |
| 6 | Multiple permissive RLS policies (27) | Supabase advisor | Separate "own" and "admin" SELECT policies. **Not changed:** merging policies is a security change that needs its own review |
| 7 | Small product photos | Photos are 242 × 148 px (light) | No problem for speed; the owner was asked for larger photos for quality |

## Changes made
- **One parallel catalogue wave.** Categories, products, sizes (now including `is_available`), photos, stock and the bargain switch are fetched together. 6 requests became 5, and 3 waves became 1. The `catalogue-availability` Edge Function is no longer called; it stays deployed for compatibility.
- **Parallel start-up.** Delivery areas and the saved session load at the same time as the catalogue. The basket still waits for the catalogue, because it is checked against current sizes and prices.
- **Start-up screen.**
  - Brand word and three-dot animation, with "Preparing your fresh basket…".
  - Inline CSS with no image or library; reduced motion is respected.
  - Removed as soon as the catalogue is on screen; it never waits for offers or account data.
  - 8-second safety timeout; on failure it shows a "Try again" button.
- **7 hot-path indexes** (migration `20261202110000_hot_path_indexes.sql`, applied to QA).

## Before and after (measured)
| Operation | Before | After | Notes |
|---|---|---|---|
| Homepage: catalogue on screen (ms) | 5245, 2481, 1544 | 2797, 943, 1384, 1088 | Median about 2481 → 1236. Large run-to-run variance from QA network latency, so the gain is real but not precise |
| Catalogue requests | 6 in 3 waves | 5 in 1 wave | Counted |
| First contentful paint (ms) | 212, 156 | 404, 172 | The start-up screen paints first. No regression beyond noise |
| API requests on homepage load (signed-in) | 33 | 32 | — |
| Product listing, cart, checkout, admin, staff dashboards | Not measured | Not measured | Index and code-level changes only |
| Index effect | Not measurable | — | QA tables are tiny (134 products) |

Not measured: largest contentful paint, interaction to next paint and cumulative layout shift. Resource timing was available, but PerformanceObserver results were not captured.

## Remaining and recommended
- Measure on a real phone over 4G, and in a fresh session, after the preview is deployed.
- `loadExtras` (banners, deals, free items, memberships) still runs after the catalogue. It could run in parallel once it is confirmed not to need product data.
- Review merging the "own" and "admin" RLS policies (advisor #6) separately, with tests.
- Admin orders loads the 100 latest orders and their items. Add pagination when volume grows.
- Lightweight monitoring: a slow-request log (operation name, duration, status, correlation id, no personal data) sampled in the browser. Designed, not built.
