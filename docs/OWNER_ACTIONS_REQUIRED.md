# Owner actions required — 28 Nov 2026

## Approvals
1. **Production release:** done on 28 Nov (docs/release-2026-11-28-production.md). The admin fixes followed the same day (main `9d8c04c`, admin-ops v12), then the staff site (main `05ca593`).
2. **Owner tier and MFA** (SECURITY_AUDIT H-1). *28 Nov: owner chose "Not now".* Decide:
   - whether to add an `owner` role above `admin` (only the owner can add or remove admins and change payment settings);
   - whether to require two-step sign-in (an authenticator app) for owner and admin accounts.

   This changes how you sign in, so it needs your yes.
3. **Staff website:** done 28 Nov at `taajamandi-staff.vercel.app` (DEPLOYMENT_GUIDE §5). Remaining: add `https://taajamandi-staff.vercel.app/staff.html` to Supabase Auth redirect URLs (production).
4. **Load testing above 500 users:** approve a distributed tool (k6 Cloud or Grafana Cloud k6; there's a free tier, paid beyond it) and a QA test window.
5. **Phone OTP:** after DLT approval, follow SMS_OTP_SETUP ("How to add your SMS key later").

## Settings only you can change (dashboards)
- **Supabase → Auth → Passwords:** turn on leaked-password protection (production and QA).
- **Supabase → Auth → Rate Limits:** set a low SMS-per-hour limit before phone login.
- **QA project secrets:** QA still holds **live** Razorpay keys (noted 21 Nov). Replace them with test keys, and never use live keys in QA.
- **Supabase plan:** consider Pro for daily backups and point-in-time recovery (DISASTER_RECOVERY).

## Backups (only you can do these, because they need your database password)
- Run `run-database-backup.ps1` now. The last full backup is 19 Nov, which is before the 21–22 Nov releases.
- Do a practice restore into a local throwaway database (DISASTER_RECOVERY), then note the date.

## Business decisions
- **Track stock:** which sizes to turn on, only where you count real stock.
- **Milk and Meat:** when products, supply and delivery are ready, they need real categories and products. They stay "coming soon" and can't be ordered until then.
- **Offers:** free item offer dates and whether COD is allowed per offer.
- From earlier notes:
  - fix the dates on the expired coupon, deal and banner;
  - rename the free offers;
  - optionally disable the old automatic "Free gifts" campaign;
  - test one live membership join;
  - expire the old unpaid order TM-20261121-63765331 (Admin → Check online payments).

## Secret names (never values) — where each lives
- **Vercel:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (public).
- **Supabase Edge Function secrets:**
  - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `TAAJA_ALLOW_LIVE_PAYMENTS`;
  - `SEND_SMS_HOOK_SECRET`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_TEMPLATE_VAR`, `MSG91_API_URL`.
