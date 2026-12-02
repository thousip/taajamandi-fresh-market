# API and integration setup guide (2 Dec 2026)

**Placeholders only.** Never paste secrets in chat, GitHub or the website. QA project: `tcdpbutitfrtunarhxhz`. Production: `qebdpjzhbqzjbvjqeztl` (changes need your approval).

| Provider | Purpose | Secret names (Supabase → Edge Functions → Secrets) | Where to get them | Safe test | State |
|---|---|---|---|---|---|
| Razorpay | Online payment: normal orders, mixed baskets, bulk orders | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `TAAJA_ALLOW_LIVE_PAYMENTS=false` | Razorpay dashboard → **Test mode** → API keys; Webhooks | Test keys (`rzp_test_…`) and Razorpay test cards on QA only | Code ready; **QA has no test keys yet** |
| Razorpay webhook | Server-side payment confirmation | URL `https://<project>.supabase.co/functions/v1/razorpay-webhook`; events `payment.captured`, `payment.failed`, `payment.authorized`, `order.paid`, `refund.processed` | Razorpay → Settings → Webhooks | Send a test event; check `payment_webhook_events` | Code ready |
| MSG91 (via Supabase Auth Send SMS hook) | Phone OTP | `SEND_SMS_HOOK_SECRET`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_TEMPLATE_VAR`, `MSG91_API_URL` | MSG91 dashboard (DLT-approved template) | Only to your own test number, with approval | Not configured (see SMS_OTP_SETUP.md) |
| Notifications (SMS, WhatsApp, email) | Order and bulk-offer messages | `TAAJA_NOTIFICATIONS_ENABLED=false`, `NOTIFY_PROVIDER=none` | Chosen provider later | Read `notification_outbox` (status `dry_run`) | **Disabled.** Events are recorded, nothing is sent |
| Supabase Auth | Sign-in, sessions | Managed by Supabase | — | — | Live; owner to-dos: leaked-password protection; staff-site redirect URL |
| Vercel | Website hosting | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (public, RLS-protected) | Vercel project settings | Previews use QA automatically | Live |
| Analytics | — | none | — | — | None in the storefront |

## Order of setup on QA
1. Add the Razorpay **test** keys and webhook secret to the QA function secrets.
2. Add the webhook in Razorpay test mode pointing at the QA URL.
3. Test:
   - a single online order;
   - a mixed Instant + Advance basket;
   - a bulk offer (accept → pay → confirmed), using Razorpay test cards only.
4. Keep `TAAJA_ALLOW_LIVE_PAYMENTS=false` and notifications disabled.

## Database and Edge Functions deployed to QA
- **Migrations:**
  - `20261201100000_instant_advance_checkout`
  - `20261202100000_auto_confirm_bargain_orders`
  - `20261202110000_hot_path_indexes`
  - `20261203100000_zone_admins`
  - `20261204100000_merge_delivery_zones`
- **Rollbacks** are in `supabase/rollback/`. Run them newest first.
- **Edge Functions:** `create-order` v10, `payment-ops` v29, `admin-ops` v32.
