# Production release — 28 Nov 2026 (owner approved: "Approve release")

## Before
- **Preflight (read-only):**
  - production's checkout and order-status functions were byte-identical to QA's;
  - production `admin-ops` v10 was identical to the version the change was built on;
  - `main` = `664edf7` (fast-forward possible);
  - 11 orders, 6 open.
- **Backup: no fresh backup was taken.** The owner chose "Proceed without backup". The latest full backup is still 19 Nov.

## Done (in this order)
1. **Database:** migration `inventory_delivery_controls` applied to `qebdpjzhbqzjbvjqeztl`, the same SQL as QA. All 10 new or changed functions have the same source hash as QA. 11 orders unchanged; every switch at its default (0 sizes tracked, 0 products switched off, bargaining on).
2. **Function:** `admin-ops` v11 deployed, with bundle `af61b5e2…`, the same as QA v28.
3. **Website:** `main` fast-forwarded from `664edf7` to `5914835` (no force-push). Vercel deployment `dpl_61nYGB2mcsuzhvpbcUUbK2DpEkTQ` is READY on `tajjamandi.in`, `www.tajjamandi.in` and `taajamandi.vercel.app`.

## Checked on the live site
- `env-config.js`: production, `qebdpjzhbqzjbvjqeztl`, commit `5914835`.
- Headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`.
- `/`, `/vegetables`, `/milk`, `/staff.html`, `/terms.html`, the theme CSS and the hero script all return 200.
- Browser:
  - no QA banner;
  - 133 product cards, which equals the 133 active products in the database;
  - 3D stages and badges on every card;
  - Milk and Meat shown as coming soon.
- The only API error since the release is one `POST /auth/v1/token` 400: a stale saved sign-in being refreshed in the checking browser, unrelated to the release.
- **Not checked:** a signed-in admin opening the new tabs, and a live order. No production orders were placed.

## Rollback
- **Website:** promote `dpl_DKcpeWvyWwWF6Kw8RJEsGytN9PQb` (commit `664edf7`) in Vercel. The old site works with the new database.
- **Database:** `supabase/rollback/20261128100000_inventory_delivery_controls_rollback.sql`. It refuses while switches are in use or stock is reserved.
- **Function:** redeploy `admin-ops` from `664edf7`.
