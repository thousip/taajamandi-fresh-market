// Supabase Send SMS Auth Hook handler (runtime-neutral so it runs in Deno and in Node tests).
// Supabase Auth generates, expires and verifies the OTP; this handler only delivers it.
// Request (signed by Supabase, Standard Webhooks): headers webhook-id / webhook-timestamp / webhook-signature,
// body { user: { phone, ... }, sms: { otp } }. Response: 200 {} on success, otherwise
// { "error": { "http_code": <number>, "message": "<text>" } } (Supabase docs, Send SMS Hook).
// Never logs the OTP, credentials or full phone numbers.
import type { SmsProvider } from "./providers/sms-provider.ts";

export interface WebhookVerifier { verify(payload: string, headers: Record<string, string>): unknown }

export interface HookDeps {
  verifier: WebhookVerifier | null; // null = hook secret missing
  provider: SmsProvider | null; // null = provider credentials missing
  missingConfig?: string[];
  seenIds?: Map<string, number>; // replay guard (per instance)
  now?: () => number;
  log?: (msg: string) => void;
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });
const fail = (status: number, message: string, extra: Record<string, string> = {}) =>
  json({ error: { http_code: status, message } }, status, extra);

/** India-only: returns 91XXXXXXXXXX (12 digits) or null. Accepts +91XXXXXXXXXX, 91XXXXXXXXXX or a 10-digit mobile. */
export function normalizeIndianMobile(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const digits = phone.replace(/[\s\-()+]/g, "");
  if (!/^\d+$/.test(digits)) return null;
  const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 10 ? digits : null;
  return local && /^[6-9]\d{9}$/.test(local) ? "91" + local : null;
}

export const maskMobile = (m: string) => m.replace(/^(\d{2})\d+(\d{2})$/, "$1******$2");

export async function handleSendSmsHook(req: Request, deps: HookDeps): Promise<Response> {
  const log = deps.log ?? (() => {});
  if (req.method !== "POST") return fail(405, "Method not allowed");
  if (!deps.verifier) { log("send-sms-otp: SEND_SMS_HOOK_SECRET is not configured"); return fail(500, "SMS hook is not configured"); }
  const raw = await req.text();
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  try {
    deps.verifier.verify(raw, headers); // Standard Webhooks: signature + timestamp tolerance
  } catch {
    log("send-sms-otp: rejected request with an invalid signature or timestamp");
    return fail(401, "Invalid hook signature");
  }
  // Replay guard: a webhook-id is delivered once per instance within the timestamp window.
  const id = headers["webhook-id"] ?? "";
  const now = (deps.now ?? Date.now)();
  if (deps.seenIds) {
    for (const [k, t] of deps.seenIds) if (now - t > 10 * 60 * 1000) deps.seenIds.delete(k);
    if (deps.seenIds.has(id)) { log("send-sms-otp: replayed webhook-id rejected"); return fail(409, "Duplicate hook delivery"); }
  }
  let body: { user?: { phone?: unknown }; sms?: { otp?: unknown } };
  try { body = JSON.parse(raw); } catch { return fail(400, "Malformed hook payload"); }
  const otp = body?.sms?.otp;
  if (typeof otp !== "string" || !/^\d{4,10}$/.test(otp)) return fail(400, "Malformed hook payload");
  const mobile = normalizeIndianMobile(body?.user?.phone);
  if (!mobile) return fail(400, "Please use a valid Indian mobile number.");
  if (!deps.provider) {
    log(`send-sms-otp: SMS provider not configured (missing: ${(deps.missingConfig ?? []).join(", ")})`);
    return fail(500, "SMS delivery is not configured");
  }
  deps.seenIds?.set(id, now);
  const result = await deps.provider.sendOtp(mobile, otp);
  if (!result.ok) {
    deps.seenIds?.delete(id); // let Supabase retry the same delivery
    log(`send-sms-otp: ${deps.provider.name} failed for ${maskMobile(mobile)} (${result.reason ?? "unknown"})`);
    return result.retryable
      ? fail(503, "SMS could not be sent right now. Please try again shortly.", { "retry-after": "5" })
      : fail(500, "SMS could not be sent.");
  }
  log(`send-sms-otp: sent via ${deps.provider.name} to ${maskMobile(mobile)}`);
  return json({}, 200);
}
