// payment-ops: Razorpay online payment for regular orders (launch build, 21 Nov 2026).
// 1 Dec 2026: checkout groups (Instant + Advance in one basket) are paid with ONE Razorpay order for the group total:
//   start / verify / abandon accept { group_id } instead of { order_id }; reconcile syncs each open group once.
//   A child order of a group cannot be paid on its own.
// Actions (all need a signed-in user; the gateway also checks the JWT):
//   config     -> { online_enabled, methods } (never returns secrets; methods = labels the Razorpay account has enabled)
//   start      -> creates (or reuses) the Razorpay order for the customer's own unpaid online order, for the total the
//                 SERVER calculated, and returns only what Razorpay Checkout needs (public key id, order id, amount)
//   verify     -> checks the checkout signature AND fetches the payment from Razorpay; only then records it
//   abandon    -> the customer closed or failed the payment: if Razorpay holds no payment for it, the unpaid order is
//                 cancelled now, its items and chosen free item go back to the basket (nothing was charged)
//   reconcile  -> admin/manager: applies missed payments from Razorpay and expires unpaid orders after the
//                 payment window (their items go back to the customer's basket)
// The browser can never mark an order paid. Secrets (Supabase function secrets only): RAZORPAY_KEY_ID,
// RAZORPAY_KEY_SECRET; live keys are refused unless TAAJA_ALLOW_LIVE_PAYMENTS=true (owner decision, production).
import { createClient } from "npm:@supabase/supabase-js@2";
import { paymentsConfigured, verifyPaymentSignature } from "./razorpay.ts";
import { enabledMethodLabels } from "./methods.ts";

const PAYMENT_WINDOW_MINUTES = 30; // unpaid online orders older than this are expired by reconcile
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
function key(a: string, b: string) {
  const raw = Deno.env.get(a);
  if (raw) {
    try {
      const p = JSON.parse(raw);
      if (p.default) return p.default;
    } catch {
      /* fall through */
    }
  }
  const v = Deno.env.get(b);
  if (!v) throw new Error("Server configuration is incomplete");
  return v;
}
type Rzp = { ok: boolean; status: number; data: Record<string, unknown> };
async function razorpay(method: string, path: string, keyId: string, keySecret: string, body?: unknown): Promise<Rzp> {
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(`${keyId}:${keySecret}`) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
// Payment methods enabled on the Razorpay account (5 Dec 2026), cached for 10 minutes per instance. A slow or failed
// lookup never blocks checkout: it returns [] and the website shows a generic online-payment option.
let methodsCache: { at: number; labels: string[] } | null = null;
async function accountMethods(keyId: string, keySecret: string): Promise<string[]> {
  if (methodsCache && Date.now() - methodsCache.at < 10 * 60 * 1000) return methodsCache.labels;
  try {
    const res = await fetch("https://api.razorpay.com/v1/methods", {
      headers: { Authorization: "Basic " + btoa(`${keyId}:${keySecret}`) },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return [];
    const labels = enabledMethodLabels(await res.json().catch(() => null));
    if (labels.length) methodsCache = { at: Date.now(), labels };
    return labels;
  } catch {
    return [];
  }
}
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return reply({ error: "Sign in required" }, 401);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const uc = createClient(url, key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: ae } = await uc.auth.getUser();
    if (ae || !user) return reply({ error: "Invalid session" }, 401);
    const db = createClient(url, key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const body = await req.json().catch(() => ({}));
    const keyId = Deno.env.get("RAZORPAY_KEY_ID") ?? "";
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET") ?? "";
    const configured = paymentsConfigured(keyId, keySecret, Deno.env.get("TAAJA_ALLOW_LIVE_PAYMENTS"));

    if (body.action === "config") return reply(configured ? { online_enabled: true, methods: await accountMethods(keyId, keySecret) } : { online_enabled: false, methods: [] });
    if (!configured) return reply({ error: "Online payment is not available yet. Please choose Cash on Delivery." }, 503);

    const apply = (source: string, rzpOrder: string, payment: Record<string, unknown>) => {
      const st = String(payment.status ?? "");
      const outcome = st === "captured" ? "captured" : st === "authorized" ? "authorized" : st === "failed" ? "failed" : null;
      if (!outcome) return Promise.resolve({ data: { result: "not_final", razorpay_status: st }, error: null });
      return db.rpc("apply_order_payment", {
        p_source: source, p_event_id: null, p_event_type: `payment.${st}`, p_razorpay_order_id: rzpOrder,
        p_razorpay_payment_id: String(payment.id ?? ""), p_amount_paise: Number(payment.amount), p_outcome: outcome,
        p_refunded_paise: null, p_payload: payment,
      });
    };
    const ownOrder = async (orderId: unknown) => {
      if (typeof orderId !== "string" || !uuidRe.test(orderId)) return null;
      const { data } = await db.from("orders").select("id,order_number,user_id,status,payment_method,payment_status,total_paise,placed_at,checkout_group_id")
        .eq("id", orderId).eq("user_id", user.id).maybeSingle();
      return data;
    };
    const paymentRow = async (orderId: string) => {
      const { data } = await db.from("payments").select("id,provider_order_id,provider_payment_id,status")
        .eq("order_id", orderId).eq("provider", "razorpay").order("created_at").limit(1).maybeSingle();
      return data;
    };
    // Cancels an unpaid online order (items back to the basket) and restores the free item the customer had chosen.
    const releaseUnpaid = async (orderId: string, reason: string) => {
      const { data: gift } = await db.from("order_items").select("promo_id").eq("order_id", orderId).eq("promo_type", "free_item").limit(1).maybeSingle();
      const { error } = await db.rpc("expire_unpaid_online_order", { p_order_id: orderId, p_reason: reason });
      if (error) { console.error("release unpaid order failed", error.code); return false; }
      if (gift?.promo_id) {
        const { data: offer } = await db.from("free_offers").select("id").eq("id", gift.promo_id).eq("is_enabled", true).maybeSingle();
        if (offer) await db.from("carts").update({ free_offer_id: offer.id }).eq("user_id", user.id);
      }
      return true;
    };
    // Applies any captured/authorized payment Razorpay holds for this Razorpay order (missed callback or webhook).
    const syncFromRazorpay = async (rzpOrder: string, source: string) => {
      const r = await razorpay("GET", `orders/${encodeURIComponent(rzpOrder)}/payments`, keyId, keySecret);
      if (!r.ok) return { synced: false };
      const items = (r.data.items as Record<string, unknown>[] | undefined) ?? [];
      const best = items.find((p) => p.status === "captured") ?? items.find((p) => p.status === "authorized");
      if (!best) return { synced: true, paid: false };
      const { data } = await apply(source, rzpOrder, best);
      return { synced: true, paid: best.status === "captured", result: data };
    };

    const ownGroup = async (groupId: unknown) => {
      if (typeof groupId !== "string" || !uuidRe.test(groupId)) return null;
      const { data } = await db.from("checkout_groups").select("id,reference,user_id,payment_method,payment_status,total_paise,provider_order_id")
        .eq("id", groupId).eq("user_id", user.id).maybeSingle();
      return data;
    };
    const groupChildren = async (groupId: string) => {
      const { data } = await db.from("orders").select("id,status,payment_status").eq("checkout_group_id", groupId);
      return data || [];
    };
    const groupPaymentStatus = async (groupId: string) => {
      const { data } = await db.from("checkout_groups").select("payment_status").eq("id", groupId).maybeSingle();
      return data?.payment_status as string | undefined;
    };

    if (body.group_id !== undefined) {
      const group = await ownGroup(body.group_id);
      if (!group) return reply({ error: "Checkout not found." }, 404);
      if (group.payment_method !== "razorpay") return reply({ error: "This checkout is Cash on Delivery." }, 409);
      const kids = await groupChildren(group.id);
      const allPending = kids.length > 0 && kids.every((k: { status: string }) => k.status === "pending");

      if (body.action === "start") {
        if (group.payment_status === "paid") return reply({ success: true, already_paid: true });
        if (!allPending || !["pending", "failed"].includes(group.payment_status)) {
          return reply({ error: kids.every((k: { status: string }) => k.status === "cancelled")
            ? "This checkout was cancelled because the payment was not completed. Your items are back in your basket."
            : "This checkout is not waiting for payment." }, 409);
        }
        let rzpOrder = group.provider_order_id as string | null;
        if (rzpOrder) {
          const s = await syncFromRazorpay(rzpOrder, "reconcile");
          if (s.paid) return reply({ success: true, already_paid: true });
        } else {
          const r = await razorpay("POST", "orders", keyId, keySecret, {
            amount: group.total_paise, currency: "INR", receipt: String(group.reference).slice(0, 40),
            notes: { checkout_group_id: group.id, reference: group.reference },
          });
          if (!r.ok || typeof r.data.id !== "string") {
            console.error("razorpay order create failed", r.status, (r.data.error as { code?: string } | undefined)?.code);
            for (const k of kids) await releaseUnpaid(k.id, "Online payment could not be started");
            return reply({ error: "Online payment could not be started. Nothing was charged and your items are back in your basket. Please try again.", restored: true }, 502);
          }
          const { data: att, error: attErr } = await db.rpc("attach_razorpay_group", {
            p_user_id: user.id, p_group_id: group.id, p_razorpay_order_id: r.data.id, p_amount_paise: group.total_paise,
          });
          if (attErr) return reply({ error: ["22023", "P0002"].includes(attErr.code ?? "") ? attErr.message : "Could not start the payment." }, 409);
          rzpOrder = (att as { razorpay_order_id: string }).razorpay_order_id;
        }
        return reply({ success: true, key_id: keyId, razorpay_order_id: rzpOrder, amount: group.total_paise, currency: "INR", order_number: group.reference });
      }

      if (body.action === "abandon") {
        if (group.payment_status === "paid") return reply({ success: true, paid: true });
        if (!allPending || !["pending", "failed"].includes(group.payment_status)) return reply({ success: true, cancelled: false });
        if (group.provider_order_id) {
          const s = await syncFromRazorpay(group.provider_order_id, "reconcile");
          if (!s.synced) return reply({ error: "Could not confirm the payment status with Razorpay. Your order will update automatically." }, 502);
          if (s.paid) return reply({ success: true, paid: true });
          if ((await groupPaymentStatus(group.id)) === "authorized") return reply({ success: true, cancelled: false, authorized: true });
        }
        for (const k of kids) await releaseUnpaid(k.id, "Online payment not completed");
        return reply({ success: true, cancelled: true });
      }

      if (body.action === "verify") {
        const rzpOrder = String(body.razorpay_order_id ?? ""), rzpPayment = String(body.razorpay_payment_id ?? "");
        if (!group.provider_order_id || group.provider_order_id !== rzpOrder) return reply({ error: "This payment does not belong to this checkout." }, 409);
        if (!(await verifyPaymentSignature(rzpOrder, rzpPayment, body.razorpay_signature ?? null, keySecret))) {
          return reply({ error: "Payment could not be verified." }, 400);
        }
        const r = await razorpay("GET", `payments/${encodeURIComponent(rzpPayment)}`, keyId, keySecret);
        if (!r.ok || r.data.order_id !== rzpOrder) return reply({ error: "Payment could not be confirmed with Razorpay yet. We will update your order automatically." }, 502);
        const { data, error } = await apply("verify", rzpOrder, r.data);
        if (error) return reply({ error: "Payment received but not yet recorded. We will update your order automatically." }, 500);
        const result = (data as { result?: string; payment_status?: string }) ?? {};
        return reply({ success: true, paid: result.payment_status === "paid", result: result.result, payment_status: result.payment_status });
      }
      return reply({ error: "Unknown payment action" }, 400);
    }

    if (body.action === "start") {
      const order = await ownOrder(body.order_id);
      if (!order) return reply({ error: "Order not found." }, 404);
      if (order.checkout_group_id) return reply({ error: "This order is paid together with its checkout.", group_id: order.checkout_group_id }, 409);
      if (order.payment_method !== "razorpay") return reply({ error: "This order is Cash on Delivery." }, 409);
      if (order.payment_status === "paid") return reply({ success: true, already_paid: true });
      if (order.status !== "pending" || !["pending", "failed"].includes(order.payment_status)) {
        return reply({ error: order.status === "cancelled" ? "This order was cancelled because the payment was not completed. Your items are back in your basket." : "This order is not waiting for payment." }, 409);
      }
      const pay = await paymentRow(order.id);
      if (!pay) return reply({ error: "Payment record missing. Please contact support." }, 409);
      let rzpOrder = pay.provider_order_id as string | null;
      if (rzpOrder) {
        const s = await syncFromRazorpay(rzpOrder, "reconcile");
        if (s.paid) return reply({ success: true, already_paid: true });
      } else {
        const r = await razorpay("POST", "orders", keyId, keySecret, {
          amount: order.total_paise, currency: "INR", receipt: String(order.order_number).slice(0, 40),
          notes: { order_id: order.id, order_number: order.order_number },
        });
        if (!r.ok || typeof r.data.id !== "string") {
          console.error("razorpay order create failed", r.status, (r.data.error as { code?: string } | undefined)?.code);
          // Nothing was charged: cancel this attempt now and give the basket back, so no unpaid order lingers.
          await releaseUnpaid(order.id, "Online payment could not be started");
          return reply({ error: r.status === 401
            ? "Online payment is temporarily unavailable. Nothing was charged and your items are back in your basket. Please choose Cash on Delivery or try again later."
            : "Online payment could not be started. Nothing was charged and your items are back in your basket. Please try again.", restored: true }, 502);
        }
        const { data: att, error: attErr } = await db.rpc("attach_razorpay_order", {
          p_user_id: user.id, p_order_id: order.id, p_razorpay_order_id: r.data.id, p_amount_paise: order.total_paise,
        });
        if (attErr) return reply({ error: ["22023", "P0002"].includes(attErr.code ?? "") ? attErr.message : "Could not start the payment." }, 409);
        rzpOrder = (att as { razorpay_order_id: string }).razorpay_order_id;
      }
      return reply({ success: true, key_id: keyId, razorpay_order_id: rzpOrder, amount: order.total_paise, currency: "INR", order_number: order.order_number });
    }

    if (body.action === "abandon") {
      const order = await ownOrder(body.order_id);
      if (!order) return reply({ error: "Order not found." }, 404);
      if (order.checkout_group_id) return reply({ error: "This order is paid together with its checkout.", group_id: order.checkout_group_id }, 409);
      if (order.payment_method !== "razorpay") return reply({ error: "This order is Cash on Delivery." }, 409);
      if (order.payment_status === "paid") return reply({ success: true, paid: true });
      if (order.status !== "pending" || !["pending", "failed"].includes(order.payment_status)) return reply({ success: true, cancelled: false });
      const pay = await paymentRow(order.id);
      if (pay?.provider_order_id) {
        const s = await syncFromRazorpay(pay.provider_order_id, "reconcile");
        if (!s.synced) return reply({ error: "Could not confirm the payment status with Razorpay. Your order will update automatically." }, 502);
        if (s.paid) return reply({ success: true, paid: true });
        const { data: fresh } = await db.from("orders").select("payment_status").eq("id", order.id).maybeSingle();
        if (fresh?.payment_status === "authorized") return reply({ success: true, cancelled: false, authorized: true });
      }
      await releaseUnpaid(order.id, "Online payment not completed");
      return reply({ success: true, cancelled: true });
    }

    if (body.action === "verify") {
      const order = await ownOrder(body.order_id);
      if (!order) return reply({ error: "Order not found." }, 404);
      if (order.checkout_group_id) return reply({ error: "This order is paid together with its checkout.", group_id: order.checkout_group_id }, 409);
      const pay = await paymentRow(order.id);
      const rzpOrder = String(body.razorpay_order_id ?? ""), rzpPayment = String(body.razorpay_payment_id ?? "");
      if (!pay?.provider_order_id || pay.provider_order_id !== rzpOrder) return reply({ error: "This payment does not belong to this order." }, 409);
      if (!(await verifyPaymentSignature(rzpOrder, rzpPayment, body.razorpay_signature ?? null, keySecret))) {
        return reply({ error: "Payment could not be verified." }, 400);
      }
      const r = await razorpay("GET", `payments/${encodeURIComponent(rzpPayment)}`, keyId, keySecret);
      if (!r.ok || r.data.order_id !== rzpOrder) return reply({ error: "Payment could not be confirmed with Razorpay yet. We will update your order automatically." }, 502);
      const { data, error } = await apply("verify", rzpOrder, r.data);
      if (error) return reply({ error: "Payment received but not yet recorded. We will update your order automatically." }, 500);
      const result = (data as { result?: string; payment_status?: string }) ?? {};
      return reply({ success: true, paid: result.payment_status === "paid", result: result.result, payment_status: result.payment_status });
    }

    if (body.action === "reconcile") {
      const { data: roleRows } = await db.from("user_roles").select("role").eq("user_id", user.id);
      if (!(roleRows || []).some((r: { role: string }) => ["admin", "manager"].includes(r.role))) return reply({ error: "You do not have permission" }, 403);
      const { data: open } = await db.from("orders").select("id,order_number,placed_at,payment_status,checkout_group_id")
        .eq("payment_method", "razorpay").eq("status", "pending").in("payment_status", ["pending", "failed", "authorized"]).limit(50);
      const summary = { checked: 0, paid: 0, expired: 0, waiting: 0, errors: 0 };
      const groupSync = new Map<string, { synced: boolean; paid?: boolean }>(); // one Razorpay lookup per checkout group
      for (const o of open || []) {
        summary.checked++;
        let rzpOrder: string | null = null;
        if (o.checkout_group_id) {
          const { data: g } = await db.from("checkout_groups").select("provider_order_id").eq("id", o.checkout_group_id).maybeSingle();
          rzpOrder = (g?.provider_order_id as string | null) ?? null;
        } else rzpOrder = ((await paymentRow(o.id))?.provider_order_id as string | null) ?? null;
        if (rzpOrder) {
          let s = groupSync.get(rzpOrder);
          if (!s) { s = await syncFromRazorpay(rzpOrder, "reconcile"); groupSync.set(rzpOrder, s); }
          if (!s.synced) { summary.errors++; continue; }
          if (s.paid) { summary.paid++; continue; }
        }
        const ageMin = (Date.now() - new Date(o.placed_at).getTime()) / 60000;
        if (ageMin >= PAYMENT_WINDOW_MINUTES && o.payment_status !== "authorized") {
          const { error } = await db.rpc("expire_unpaid_online_order", { p_order_id: o.id, p_reason: "Online payment not completed" });
          if (error) summary.errors++; else summary.expired++;
        } else summary.waiting++;
      }
      // 2 Dec 2026: accepted bulk offers not paid in time expire (their unpaid order is cancelled; nothing goes to a basket).
      const { data: bulk } = await db.rpc("expire_bargain_offers");
      const { data: refunds } = await db.from("orders").select("order_number,total_paise")
        .eq("payment_method", "razorpay").eq("status", "cancelled").eq("payment_status", "paid").limit(50);
      return reply({ success: true, ...summary, bulk_offers_expired: (bulk as { expired?: number } | null)?.expired ?? 0, refund_needed: refunds || [] });
    }
    return reply({ error: "Unknown payment action" }, 400);
  } catch (e) {
    console.error("payment-ops failed", e);
    return reply({ error: "The payment request could not be completed" }, 500);
  }
});
