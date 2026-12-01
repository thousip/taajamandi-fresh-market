# Instant + Advance — API and configuration guide

No keys are in the code. Set these yourself; never paste secrets in chat.

## Supabase Edge Function secrets (QA first: project tcdpbutitfrtunarhxhz → Edge Functions → Secrets)
| Secret | Value |
|---|---|
| RAZORPAY_KEY_ID | Razorpay **test** key id (`rzp_test_…`) |
| RAZORPAY_KEY_SECRET | matching test secret |
| RAZORPAY_WEBHOOK_SECRET | secret you set on the Razorpay webhook |
| TAAJA_ALLOW_LIVE_PAYMENTS | `false` (production only, with your approval) |
| TAAJA_NOTIFICATIONS_ENABLED | `false` (keep off in QA) |
| NOTIFY_PROVIDER | `none` |
SMS (MSG91) secrets are unchanged — see docs/SMS_OTP_SETUP.md.

## Razorpay dashboard (test mode)
Webhook URL `https://tcdpbutitfrtunarhxhz.supabase.co/functions/v1/razorpay-webhook`, events: payment.captured, payment.failed, payment.authorized, order.paid, refund.processed. Group payments use the same webhook (no new URL).

## Deploying to QA (already done once)
1. Apply `supabase/migrations/20261201100000_instant_advance_checkout.sql` (rollback: `supabase/rollback/…_rollback.sql`).
2. Deploy `create-order`, `payment-ops` (with `razorpay.ts`), `admin-ops`.
3. Production needs your separate approval: same steps against project qebdpjzhbqzjbvjqeztl, then merge to `main`.

## New / changed server functions
New: create_checkout_group, attach_razorpay_group, private.apply_group_payment, allocate_incoming_inventory, get_available_delivery_slots, private.cart_line_mode_allowed, private.pending_delivery_type. Changed: create_order_from_cart (8 args), order_item_reserves_stock, apply_order_payment, expire_unpaid_online_order, merge_guest_cart. Edge: create-order (group mode), payment-ops (group_id), admin-ops (allocate_bookings).
