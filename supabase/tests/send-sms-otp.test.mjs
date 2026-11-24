// send-sms-otp hook tests (Node, no network, MSG91 mocked). Uses the official Standard Webhooks library for signing
// and verification:  SW_DIR=<folder containing node_modules/standardwebhooks>  node --test supabase/tests/send-sms-otp.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { handleSendSmsHook, normalizeIndianMobile } from "../functions/send-sms-otp/handler.ts";
import { createMsg91Provider, msg91ConfigFromEnv } from "../functions/send-sms-otp/providers/msg91.ts";

const { Webhook } = createRequire(path.join(process.env.SW_DIR ?? ".", "package.json"))("standardwebhooks");
const SECRET = Buffer.from("taajamandi-test-hook-secret-32bytes!").toString("base64");
const wh = new Webhook(SECRET);
const CFG = { authKey: "test-auth-key", templateId: "tmpl_test", templateVar: "OTP", apiUrl: "https://msg91.invalid/api" };

function signed(body, { id = "msg_" + Math.random().toString(36).slice(2), ts = new Date(), tamper = false } = {}) {
  const payload = JSON.stringify(body);
  const sig = wh.sign(id, ts, payload);
  return new Request("https://hook.test/send-sms-otp", {
    method: "POST",
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(Math.floor(ts.getTime() / 1000)), "webhook-signature": tamper ? sig.replace(/.$/, sig.endsWith("A") ? "B" : "A") : sig },
    body: payload,
  });
}
const body = (phone = "+919876543210", otp = "123456") => ({ user: { id: "u1", phone }, sms: { otp } });
function mockFetch(responder) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return responder(url, init); };
  return { fn, calls };
}
const ok = () => new Response(JSON.stringify({ type: "success", message: "sent" }), { status: 200 });
function deps(fetchImpl, extra = {}) {
  const logs = [];
  return { logs, d: { verifier: new Webhook(SECRET), provider: createMsg91Provider(CFG, fetchImpl), seenIds: new Map(), log: (m) => logs.push(m), ...extra } };
}

test("valid Indian mobile numbers normalise to 91XXXXXXXXXX; invalid ones are rejected", () => {
  assert.equal(normalizeIndianMobile("+919876543210"), "919876543210");
  assert.equal(normalizeIndianMobile("919876543210"), "919876543210");
  assert.equal(normalizeIndianMobile("98765 43210"), "919876543210");
  for (const bad of ["+15551234567", "12345", "+910123456789", "abc", null, "+91987654321"]) assert.equal(normalizeIndianMobile(bad), null, String(bad));
});

test("correctly signed hook → MSG91 called once with template, mobile and OTP; 200 {} returned; nothing sensitive logged", async () => {
  const m = mockFetch(ok);
  const { d, logs } = deps(m.fn);
  const res = await handleSendSmsHook(signed(body()), d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {});
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].init.headers.authkey, "test-auth-key");
  assert.deepEqual(m.calls[0].body, { template_id: "tmpl_test", short_url: "0", recipients: [{ mobiles: "919876543210", OTP: "123456" }] });
  const all = logs.join("\n");
  assert.doesNotMatch(all, /123456|9876543210|test-auth-key/, "no OTP, full number or key in logs");
});

test("invalid signature, expired timestamp and missing hook secret are rejected without sending SMS", async () => {
  const m = mockFetch(ok);
  let r = await handleSendSmsHook(signed(body(), { tamper: true }), deps(m.fn).d);
  assert.equal(r.status, 401);
  r = await handleSendSmsHook(signed(body(), { ts: new Date(Date.now() - 20 * 60 * 1000) }), deps(m.fn).d);
  assert.equal(r.status, 401, "old timestamp refused by Standard Webhooks tolerance");
  r = await handleSendSmsHook(signed(body()), deps(m.fn, { verifier: null }).d);
  assert.equal(r.status, 500);
  assert.equal((await r.json()).error.message, "SMS hook is not configured");
  assert.equal(m.calls.length, 0);
});

test("replayed webhook-id is refused (no second SMS)", async () => {
  const m = mockFetch(ok);
  const { d } = deps(m.fn);
  const first = signed(body(), { id: "msg_replay" });
  const again = signed(body(), { id: "msg_replay" });
  assert.equal((await handleSendSmsHook(first, d)).status, 200);
  const r = await handleSendSmsHook(again, d);
  assert.equal(r.status, 409);
  assert.equal(m.calls.length, 1);
});

test("malformed payload and invalid number return Supabase error format and send nothing", async () => {
  const m = mockFetch(ok);
  for (const b of [{ user: {}, sms: { otp: "123456" } }, { user: { phone: "+919876543210" }, sms: {} }, { user: { phone: "+919876543210" }, sms: { otp: "12ab56" } }]) {
    const r = await handleSendSmsHook(signed(b), deps(m.fn).d);
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.equal(j.error.http_code, 400);
  }
  const r = await handleSendSmsHook(signed(body("+15551234567")), deps(m.fn).d);
  assert.equal((await r.json()).error.message, "Please use a valid Indian mobile number.");
  assert.equal(m.calls.length, 0);
});

test("missing MSG91 credentials: config reports which names are missing and the hook fails (never 'sent')", async () => {
  const { missing, config } = msg91ConfigFromEnv((n) => ({ MSG91_AUTH_KEY: "k" })[n]);
  assert.equal(config, undefined);
  assert.deepEqual(missing, ["MSG91_TEMPLATE_ID", "MSG91_TEMPLATE_VAR", "MSG91_API_URL"]);
  const { d, logs } = deps(async () => ok(), { provider: null, missingConfig: missing });
  const r = await handleSendSmsHook(signed(body()), d);
  assert.equal(r.status, 500);
  assert.match(logs.join(), /missing: MSG91_TEMPLATE_ID/);
});

test("MSG91 failure is never reported as success: 5xx/timeout → 503 retry-after, 4xx/error body → 500", async () => {
  let r = await handleSendSmsHook(signed(body()), deps(async () => new Response("{}", { status: 502 })).d);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("retry-after"), "5");
  r = await handleSendSmsHook(signed(body()), deps(async () => new Response(JSON.stringify({ type: "error", message: "invalid template" }), { status: 400 })).d);
  assert.equal(r.status, 500);
  r = await handleSendSmsHook(signed(body()), deps(async () => new Response(JSON.stringify({ type: "error" }), { status: 200 })).d);
  assert.equal(r.status, 500, "HTTP 200 with type=error is a failure");
  const slow = createMsg91Provider({ ...CFG, timeoutMs: 20 }, (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))));
  r = await handleSendSmsHook(signed(body()), deps(null, { provider: slow }).d);
  assert.equal(r.status, 503, "timeout is retryable");
});

test("a failed delivery can be retried by Supabase with the same webhook-id", async () => {
  let n = 0;
  const { d } = deps(async () => (++n === 1 ? new Response("{}", { status: 503 }) : ok()));
  assert.equal((await handleSendSmsHook(signed(body(), { id: "msg_retry" }), d)).status, 503);
  assert.equal((await handleSendSmsHook(signed(body(), { id: "msg_retry" }), d)).status, 200);
});
