# Disaster recovery — 28 Nov 2026

## Current backup status (checked tonight; no assumptions)

| What | Status |
|---|---|
| Production database and accounts | **One full backup**, taken by the owner on 19 Nov 2026: `Documents\TaajaMandi-backups\production-2026-11-19_220133\database-20261119-222724` (schema plus data, with checksums). **It's out of date:** releases on 21–22 Nov added tables and functions, and most of the 11 production orders came later. |
| Product images | 132 files copied and checksummed on 19 Nov (`storage\` in the same folder). Images added since then aren't backed up. |
| Supabase automatic backups | Production is on the free plan: no downloadable daily backups and no point-in-time recovery (verified 20 Nov). |
| Configuration | Code, migrations, rollback scripts and Edge Function sources are in GitHub. Secrets aren't, and must not be: they live in Supabase, Vercel and Razorpay. |
| Restore test | **Not done.** Restoring production data into QA would copy real customer data into the test system, which isn't allowed. A local restore needs the owner's database password. |

The full database copy was blocked for me tonight: it needs the production database password, and that stays with the owner. The tools are already on this PC (`C:\Program Files\PostgreSQL\19\bin\pg_dump.exe`), along with the owner's script `run-database-backup.ps1`. That script asks for the password in a hidden prompt, checks the project reference, and refuses to overwrite an existing backup.

## Recommended schedule

| What | How often | Keep | How |
|---|---|---|---|
| Database (schema, data, auth) | Daily while orders are live; also before every production migration | 14 daily + 8 weekly + 12 monthly | Upgrade production to Supabase Pro (daily backups, optional point-in-time recovery), **plus** the owner's own `pg_dump` weekly and before each release |
| Product images | Weekly and after catalogue changes | 8 weekly | Copy the `product-images` bucket (the 19 Nov method, with checksums) |
| Configuration | Every release | In git (forever) | Migrations, functions and runbooks in GitHub. Keep a **list of secret names** (never values) in `docs/OWNER_ACTIONS_REQUIRED.md` |
| Off-site copy | Weekly | 4 | Encrypted copy of the backup folder to a second location (for example an encrypted cloud drive) |

## Restore procedure (production database lost or corrupted)
1. **Stop writes:**
   - switch off online payments by removing the Razorpay key secrets in Supabase (`payment-ops` reports online payment as off when no keys are set) and post a notice;
   - optionally roll the website back to a static maintenance page by promoting an earlier Vercel deployment.
2. **Choose the restore point:**
   - Supabase Pro point-in-time recovery, if enabled; or
   - the newest verified `pg_dump` folder (check `SHA256SUMS.txt` first).
3. **Restore into a NEW Supabase project, never over the damaged one:**

   ```powershell
   & "C:\Program Files\PostgreSQL\19\bin\psql.exe" "<new project connection string>" -f schema.sql
   ```

   ```powershell
   & "C:\Program Files\PostgreSQL\19\bin\psql.exe" "<new project connection string>" -f data.sql
   ```

   Enter the connection string at a hidden prompt; never type it into chat or commit it.
4. **Re-deploy the Edge Functions** from git (`supabase/functions/*`) and set their secrets again: Razorpay keys, webhook secret, SMS secrets.
5. **Re-upload the images** from the latest `storage\` copy.
6. **Point the website at the new project:** update the Vercel production environment variables, then rebuild.
7. **Verify** (next section) before reopening orders.

## Verifying a restore
- **Row counts match** the backup's `database-metadata.json`: orders, order items, products, variants, users.
- **Schema matches.** Compare the function and policy fingerprints with `supabase/production/*_postflight.sql` (the same read-only SQL used for releases).
- **Smoke test:**
  - the catalogue loads (135 products);
  - the owner can sign in;
  - one admin page opens;
  - **no** test orders are placed in production.
- **Images:** checksums match `SHA256SUMS.txt`.

## Practice restore (safe; owner, about 30 minutes)
Restore the latest backup into a **local** throwaway database on this PC, using the local PostgreSQL 19 service, then delete it. Don't restore into QA (customer data must not go there). Record the date and result here.

## Tools
- PostgreSQL 19 client tools (installed).
- The `run-database-backup.ps1` script (in the 19 Nov backup folder).
- Supabase dashboard access.
- Vercel dashboard access.
- GitHub.
