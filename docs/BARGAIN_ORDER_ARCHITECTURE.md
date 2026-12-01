# Bulk (bargain) orders — architecture (2 Dec 2026, QA)

Built on the existing bargain tables and functions (`bargain_requests`, `submit_bargain_request`, `admin_respond_bargain`, `respond_bargain_request`) and the existing online-payment path (`payment-ops`, `attach_razorpay_order`, `apply_order_payment`, `razorpay-webhook`). It adds nothing parallel.

## Flow
1. **Customer submits a request.** The server checks it: weight-based sizes only, 5–50 kg, and the offer amount.
2. **Admin approves or counters.** Rejecting needs a reason; a counter-offer needs an amount and an expiry.
3. **Accepted.** An offer is accepted when the admin approves it, or the customer accepts a counter-offer. A trigger then sets `payment_due_at`: at least 24 hours, or the counter-offer's own expiry if that is later. The status shown is **Awaiting payment**. **No order exists yet.**
4. **A notification is recorded** in `notification_outbox` with status `dry_run`. Nothing is sent.
5. **Customer reviews and pays.**
   - The customer opens **My bargains → Review and pay** and enters an address, GPS location, area, and Instant or Advance delivery.
   - `create-order` (mode `bargain`) calls `create_bargain_order`.
   - That creates **one** order with payment method `razorpay`, one line at the negotiated total, and a payments row.
   - The delivery fee follows the area's normal rule.
6. **Payment.** It goes through the existing `payment-ops start` and Razorpay Checkout. `verify` checks the signature **and** fetches the payment from Razorpay. The webhook is applied idempotently by event id.
7. **Confirmation.** `apply_order_payment` marks the order paid. A trigger then calls `private.try_auto_confirm`, which confirms the order (or leaves it waiting for stock).

## Guarantees and where they are enforced
| Rule | Enforcement |
|---|---|
| Acceptance is not an order | The order is created only by `create_bargain_order` (server only) |
| No COD | Constraint `orders_bargain_prepaid_only`; `create-order` forces online payment; no COD option in the UI |
| One order per offer | Unique index `orders_one_open_per_bargain`; repeat calls return the same order (`duplicate: true`) |
| Not confirmed, packed or dispatched before payment | `try_auto_confirm` needs `payment_status = paid`; `admin_update_order_status` refuses unpaid online orders; the packer queue shows paid or COD orders only |
| Wrong amount, repeated webhook, second payment | Existing `apply_order_payment` results: `amount_mismatch`, `duplicate`, `duplicate_payment_refund_required` |
| Offer expiry | `create_bargain_order` refuses after `payment_due_at`; `expire_bargain_offers` (called by `payment-ops reconcile`) expires offers and cancels their unpaid order. Nothing is put into the normal basket |
| Payment arriving after expiry | Recorded as `paid_after_cancellation_refund_required`, never lost, flagged for refund in reconcile |
| Stock | The order line goes through the normal stock trigger. Instant reserves or is refused; Advance reserves, or waits for stock within the booking limit |

## Stock changing between acceptance and payment (safest behaviour, implemented)
- Stock is **not** held when an offer is accepted. Holding it would block normal customers for an offer that may never be paid.
- Stock is checked when the customer starts paying:
  - **Instant without stock is refused before any charge.** The customer can choose Advance instead.
  - **Advance** reserves stock if it exists. Otherwise it waits for stock and is allocated oldest-first, then confirmed automatically.
- The amount charged is always the negotiated amount plus the area's delivery rule. It is never recalculated silently.

## Not done
- A real Razorpay test-mode payment. QA has no test keys yet.
- Sending notifications. The outbox is dry-run only.
