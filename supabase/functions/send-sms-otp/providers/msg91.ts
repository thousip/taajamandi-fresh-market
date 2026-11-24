// MSG91 adapter (template / "flow" SMS). All provider details come from Supabase Edge Function secrets so nothing about
// the MSG91 API is hard-coded from memory: copy them from the API sample MSG91 shows for your approved OTP template.
//   MSG91_AUTH_KEY       MSG91 auth key (sent in the "authkey" request header)          required
//   MSG91_TEMPLATE_ID    MSG91 template ID of the DLT-approved OTP template              required
//   MSG91_TEMPLATE_VAR   name of the template variable that holds the OTP               required
//   MSG91_API_URL        template-SMS endpoint from the MSG91 API sample                 required
// The request body follows MSG91's template-SMS sample: { template_id, short_url: "0", recipients: [{ mobiles, <var>: otp }] }.
// Success = HTTP 2xx and a JSON body whose "type" is "success". Anything else is reported as a failure.
import type { FetchLike, SmsProvider, SmsSendResult } from "./sms-provider.ts";

export interface Msg91Config {
  authKey: string;
  templateId: string;
  templateVar: string;
  apiUrl: string;
  timeoutMs?: number;
}

export function msg91ConfigFromEnv(get: (name: string) => string | undefined): { config?: Msg91Config; missing: string[] } {
  const names = ["MSG91_AUTH_KEY", "MSG91_TEMPLATE_ID", "MSG91_TEMPLATE_VAR", "MSG91_API_URL"] as const;
  const values = Object.fromEntries(names.map((n) => [n, (get(n) ?? "").trim()]));
  const missing = names.filter((n) => !values[n]);
  if (missing.length) return { missing };
  if (!/^https:\/\//.test(values.MSG91_API_URL)) return { missing: ["MSG91_API_URL (must be https)"] };
  return {
    missing: [],
    config: { authKey: values.MSG91_AUTH_KEY, templateId: values.MSG91_TEMPLATE_ID, templateVar: values.MSG91_TEMPLATE_VAR, apiUrl: values.MSG91_API_URL },
  };
}

export function createMsg91Provider(config: Msg91Config, fetchImpl: FetchLike = fetch): SmsProvider {
  const timeoutMs = config.timeoutMs ?? 8000;
  return {
    name: "msg91",
    async sendOtp(mobile: string, otp: string): Promise<SmsSendResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(config.apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", accept: "application/json", authkey: config.authKey },
          body: JSON.stringify({ template_id: config.templateId, short_url: "0", recipients: [{ mobiles: mobile, [config.templateVar]: otp }] }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({})) as { type?: string };
        if (res.ok && data?.type === "success") return { ok: true };
        return { ok: false, reason: `msg91 http ${res.status}${data?.type ? " " + data.type : ""}`, retryable: res.status >= 500 || res.status === 429 };
      } catch (e) {
        const aborted = (e as { name?: string })?.name === "AbortError";
        return { ok: false, reason: aborted ? "msg91 timeout" : "msg91 network error", retryable: true };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
