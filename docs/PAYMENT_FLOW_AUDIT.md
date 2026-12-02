# Payment flow audit (5 Dec 2026)

## Why online payment was missing in QA checkout
The online payment option is shown only when `payment-ops` (`action: config`) reports `online_enabled: true`. That requires the function secrets `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
- **QA has no Razorpay keys** (by design: no live keys in QA, and test keys were not added). So `payment-ops` correctly answers `online_enabled: false`, and checkout offers Cash on Delivery only.
- This is a configuration gap, not a code bug. Showing the button anyway would let customers start a payment the backend cannot create, so it was not forced.
- **Production has live Razorpay configured and working.** Its records show captured, refunded and failed Razorpay payments and processed webhook events, which proves the production keys and webhook work.

## Problems found and fixed
1. **A failed config check hid online payment for the rest of the visit.**
   - The website cached any error or network failure as "online payment off".
   - Now only a definite answer is remembered; a failed check is asked again at the next checkout.
2. **Hard-coded method list.** The label said "UPI, cards, net banking" whatever the account supports.
   - `payment-ops` config now also returns `methods`: the labels the Razorpay account reports as enabled, from `GET /v1/methods`.
   - The lookup has a 2.5-second timeout, is cached for 10 minutes, and never blocks checkout.
   - Checkout lists exactly those methods, for example "Pay online now · UPI, Cards, Net banking". If Razorpay returns nothing, it shows "secure Razorpay checkout" and invents nothing.
   - The Razorpay Checkout window itself shows the account's methods.
3. Earlier fix (4 Dec): a basket with a free gift always pays online, and the button says "Continue to payment".

## The flow (unchanged, already in place and tested)
- **Single order:**
  1. `create-order` creates the order with server prices and total, refusing a mismatch.
  2. `payment-ops start` creates the Razorpay order for the server total.
  3. Razorpay Checkout opens.
  4. `payment-ops verify` checks the signature and fetches the payment from Razorpay, then `apply_order_payment` records it.
  5. The signed `razorpay-webhook` records it independently.
- **Mixed basket:**
  - one checkout group, one Razorpay order for the group total;
  - `apply_group_payment` marks the group **and both child orders** paid in one locked step;
  - duplicate events are ignored, a second payment is flagged for refund, and a wrong amount is refused.
- **Failure or closing the window:** `abandon` cancels the unpaid attempt and puts the items back in the basket. Nothing is charged, and no paid order is created.
- **Bulk (bargain) orders:**
  - accepting an offer creates no order: it waits for payment ("Awaiting payment");
  - COD is impossible (database constraint plus `create-order`);
  - confirmation happens only after a verified payment;
  - a payment after expiry is flagged for refund.
- **Automatic confirmation:** COD orders are confirmed at checkout. Online orders are confirmed only after verified payment. Advance lines waiting for stock stay "Awaiting stock".

## Tests (offline; no real payments were made)
**Razorpay helpers (11):** signatures, invalid signature, live-key guard, event mapping, enabled-methods parsing.

**Database (95):**
- group payment (IA 14–16): wrong amount, failure, success, both child orders paid, duplicate webhook, second payment;
- expiry (IA 18);
- bulk orders (AC 5–9);
- auto-confirmation (AC 1–3).

**Storefront (140):**
- online option hidden without config;
- Razorpay opens with the server's order and amount;
- paid only after server verification;
- methods listed from config;
- failed config not cached;
- bulk orders never COD.

**Not tested:** a real Razorpay payment, in QA or production. The owner will test production with a real customer order.
