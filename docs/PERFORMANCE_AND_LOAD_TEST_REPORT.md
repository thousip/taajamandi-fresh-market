# Performance and load-test report — 28 Nov 2026

**Short answer:** there is **no evidence yet** that the site supports 10,000 concurrent users. Tonight's test reached 500 simulated users against **QA only**, read-only, with **zero errors**. The latency figures mostly measure this PC's internet connection, not the server. A proper test at 1,000+ users needs a distributed load tool (plan below).

## Architecture as it scales
- **Pages and assets:** static files from Vercel's CDN (`index.html`, `public/js`, CSS, icons). Static files scale well. No server-side rendering.
- **Catalogue:** each visitor makes about 5 Supabase calls on page load:
  - categories;
  - products (about 64 KB);
  - sizes (about 42 KB);
  - images;
  - stock (about 31 KB in QA);
  - plus the `catalogue-availability` Edge Function.

  Roughly 140 KB of JSON per visitor, not cached at the edge.
- **Writes:** checkout, payments and staff actions go through Edge Functions into Postgres functions. Each runs as one short transaction.
- **Database:** Supabase Postgres, accessed through PostgREST, which handles connection pooling.

## Load test (QA, read-only)
**Script:** `scripts/load-test-qa.mjs`. It refuses to run unless `env-config.js` points at QA. Each simulated user loads products, sizes and stock 4 times.

| Users | Requests | Requests/s | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|---|
| 50 | 600 | 11.3 | 2,842 | 10,935 | 13,829 | 0% |
| 100 | 1,200 | 20.6 | 4,293 | 8,943 | 10,844 | 0% |
| 250 | 3,000 | 24.1 | 6,052 | 19,734 | 23,762 | 0% |
| 500 | 6,000 | 48.3 | 6,671 | 18,650 | 27,516 | 0% |

**How to read this:**
- **A single request takes about 0.45–0.7 s** (about 0.43 s to the first byte), measured from the same PC.
- **This PC's bandwidth was the limit.** About 45 KB average per response × 48 requests/s ≈ 17 Mbit/s, a home connection's limit. The rising p50 comes from the client queueing, not from server errors.
- **Database resource use** (CPU, connections) wasn't captured: the free plan's dashboard metrics aren't available to these tools.
- **The checks above are not run:** 1,000, 5,000 and 10,000 users. They need a distributed tool, and a single PC would only measure its own connection. Authenticated writes were also not load-tested: real orders must not be created, and QA test orders must be cleaned up afterwards.

## Bottlenecks and recommendations (in order of value)
1. **Cache the catalogue at the edge.** About 140 KB of uncached JSON per visitor is the biggest cost. Options:
   - a small Vercel Edge Function or cached JSON file, rebuilt when admins change products;
   - or `Cache-Control` on a read-only Edge Function with a 60 s TTL.

   This would cut database reads per visitor from about 5 to about 0.
2. **Trim the payloads.** Select only the columns the cards need. Products are about 476 B each today, including descriptions that cards don't show.
3. **Indexes:** queries filter on `is_active` and `product_id`. These are small tables (135 products), so no new index is needed now. `inventory_reservations` gets a partial index on held rows.
4. **Images:** already lazy-loaded with `decoding="async"` and fixed sizes. Recommendation: serve resized WebP thumbnails through Supabase image transformation (paid plan) or pre-resized copies.
5. **3D hero:** three.js (about 600 KB) loads only after the page is idle, on capable devices, and pauses when off-screen.
6. **Supabase plan:** the free plan has limited compute and connections. For real growth, move production to Pro and set up point-in-time recovery (see DISASTER_RECOVERY).

## Plan for 100 → 10,000 users (to run on QA after the owner approves the tool and its cost)

| Step | Tool | Traffic | Pass criteria |
|---|---|---|---|
| 100, 500 | k6 (local) | Browsing only (catalogue reads) | p95 < 1.5 s, errors < 0.5% |
| 1,000 | k6 Cloud or Grafana Cloud k6 (distributed) | Browsing only | p95 < 1.5 s, errors < 0.5%, Supabase CPU < 70% |
| 5,000, 10,000 | Distributed, ramped over 10 min, after edge caching | 95% browsing, 5% signed-in basket edits on QA test accounts | Same, plus no 429s from Auth |
| Writes | k6 with QA test customers | Checkout on QA only, orders cancelled and cleaned up after | No oversell; reservations equal orders |

**Never run against production.** Use QA test accounts only, and record requests/s, p50, p95 and p99, error rate, database CPU and connections.
