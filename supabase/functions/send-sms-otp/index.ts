// send-sms-otp: Supabase "Send SMS" Auth Hook (HTTP) that delivers Supabase-generated OTPs through MSG91.
// Deploy with JWT verification OFF (Supabase Auth calls it with a Standard Webhooks signature, not a user JWT);
// every request is authenticated by that signature, so it is not a public SMS endpoint.
// Secrets (Supabase Edge Function secrets only): SEND_SMS_HOOK_SECRET ("v1,whsec_..." from the Auth Hooks page),
// MSG91_AUTH_KEY, MSG91_TEMPLATE_ID, MSG91_TEMPLATE_VAR, MSG91_API_URL. See docs/sms-otp-setup.md.
import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import { handleSendSmsHook } from "./handler.ts";
import { createMsg91Provider, msg91ConfigFromEnv } from "./providers/msg91.ts";

const seenIds = new Map<string, number>();

Deno.serve((req) => {
  const secret = (Deno.env.get("SEND_SMS_HOOK_SECRET") ?? "").replace("v1,whsec_", "").trim();
  const { config, missing } = msg91ConfigFromEnv((n) => Deno.env.get(n));
  return handleSendSmsHook(req, {
    verifier: secret ? new Webhook(secret) : null,
    provider: config ? createMsg91Provider(config) : null,
    missingConfig: missing,
    seenIds,
    log: (m) => console.log(m),
  });
});
