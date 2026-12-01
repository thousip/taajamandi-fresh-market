// Order notification adapter (1 Dec 2026) — a SAFE PLACEHOLDER. It is not called by any Edge Function yet.
//
// Nothing is ever sent unless TAAJA_NOTIFICATIONS_ENABLED is exactly "true" AND a provider is configured. While disabled
// (the default, and the only setting allowed in QA without the owner's approval) every message is returned as a
// "dry_run" record so it can be logged or shown to staff, but no SMS, WhatsApp or email leaves the server.
// Pure module: no Deno or network APIs, so it runs in Deno and in Node tests. A provider is injected by the caller.

export type NotificationEvent =
  | "checkout_placed" // one checkout (Instant and/or Advance orders) was created
  | "payment_confirmed" // the server verified the payment
  | "payment_failed"
  | "booking_allocated" // an Advance booking got its stock
  | "order_out_for_delivery"
  | "order_delivered"
  | "order_cancelled";

export interface NotificationMessage {
  event: NotificationEvent;
  to: string; // +91XXXXXXXXXX
  text: string;
}
export interface NotificationProvider {
  name: string;
  send(msg: NotificationMessage): Promise<{ ok: boolean; id?: string; error?: string }>;
}
export interface NotificationConfig {
  enabled: boolean;
  provider: string; // "none" | "msg91" | ... (configured later by the owner)
}

export function notificationConfigFromEnv(get: (k: string) => string | undefined): NotificationConfig {
  const provider = (get("NOTIFY_PROVIDER") ?? "none").trim().toLowerCase() || "none";
  return { enabled: get("TAAJA_NOTIFICATIONS_ENABLED") === "true" && provider !== "none", provider };
}

const MOBILE = /^\+91[6-9]\d{9}$/;

// Short customer texts. Amounts are in paise and formatted here; no prices are invented.
export function renderNotification(event: NotificationEvent, data: Record<string, unknown>): string {
  const rs = (p: unknown) => "Rs " + (Number(p ?? 0) / 100).toFixed(2);
  const ref = String(data.reference ?? data.order_number ?? "");
  switch (event) {
    case "checkout_placed": return `TaajaMandi: we received your order ${ref} for ${rs(data.total_paise)}.`;
    case "payment_confirmed": return `TaajaMandi: payment of ${rs(data.total_paise)} received for ${ref}. Thank you.`;
    case "payment_failed": return `TaajaMandi: your payment for ${ref} did not complete. Nothing was charged.`;
    case "booking_allocated": return `TaajaMandi: stock is reserved for your Advance booking ${ref}.`;
    case "order_out_for_delivery": return `TaajaMandi: your order ${ref} is on the way.`;
    case "order_delivered": return `TaajaMandi: your order ${ref} was delivered.`;
    case "order_cancelled": return `TaajaMandi: your order ${ref} was cancelled.`;
  }
}

export async function sendNotification(
  cfg: NotificationConfig,
  provider: NotificationProvider | null,
  msg: NotificationMessage,
): Promise<{ status: "dry_run" | "sent" | "failed" | "invalid"; detail?: string }> {
  if (!MOBILE.test(msg.to)) return { status: "invalid", detail: "mobile number must be +91 and 10 digits" };
  if (!cfg.enabled || !provider || provider.name !== cfg.provider) return { status: "dry_run" };
  try {
    const r = await provider.send(msg);
    return r.ok ? { status: "sent", detail: r.id } : { status: "failed", detail: r.error };
  } catch (e) {
    return { status: "failed", detail: e instanceof Error ? e.message : "provider error" };
  }
}
