// Notification placeholder tests (Node, no network): nothing is sent unless explicitly enabled with a provider.
//   node --test supabase/tests/notifications.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { notificationConfigFromEnv, renderNotification, sendNotification } from "../functions/_shared/notifications.ts";

const env = (o) => (k) => o[k];
const spy = (name = "msg91") => { const sent = []; return { sent, provider: { name, send: async (m) => { sent.push(m); return { ok: true, id: "x1" }; } } }; };
const msg = { event: "checkout_placed", to: "+919000000001", text: "hi" };

test("disabled by default: dry run, the provider is never called", async () => {
  const { sent, provider } = spy();
  for (const e of [{}, { TAAJA_NOTIFICATIONS_ENABLED: "true" }, { NOTIFY_PROVIDER: "msg91" }, { TAAJA_NOTIFICATIONS_ENABLED: "TRUE", NOTIFY_PROVIDER: "msg91" }]) {
    const cfg = notificationConfigFromEnv(env(e));
    assert.equal(cfg.enabled, false);
    assert.deepEqual(await sendNotification(cfg, provider, msg), { status: "dry_run" });
  }
  assert.equal(sent.length, 0);
});

test("enabled with the matching provider sends once; a mismatched provider stays a dry run", async () => {
  const cfg = notificationConfigFromEnv(env({ TAAJA_NOTIFICATIONS_ENABLED: "true", NOTIFY_PROVIDER: "msg91" }));
  const a = spy("msg91"), b = spy("other");
  assert.deepEqual(await sendNotification(cfg, a.provider, msg), { status: "sent", detail: "x1" });
  assert.deepEqual(await sendNotification(cfg, b.provider, msg), { status: "dry_run" });
  assert.equal(a.sent.length, 1);
  assert.equal(b.sent.length, 0);
});

test("invalid numbers are refused before any provider call; texts use the server's amounts", async () => {
  const a = spy();
  const cfg = { enabled: true, provider: "msg91" };
  assert.equal((await sendNotification(cfg, a.provider, { ...msg, to: "9000000001" })).status, "invalid");
  assert.equal(a.sent.length, 0);
  assert.equal(renderNotification("checkout_placed", { reference: "TMG-1", total_paise: 12345 }), "TaajaMandi: we received your order TMG-1 for Rs 123.45.");
});
