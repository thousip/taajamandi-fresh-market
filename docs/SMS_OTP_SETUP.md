# Phone OTP login: Supabase Auth + MSG91 (setup and activation)

Status (28 Nov 2026):
- `send-sms-otp` is deployed to **QA only** (24 Nov). It refuses every request until its secrets are set.
- The Send SMS hook and phone login are **off** in QA and production.
- No SMS has ever been sent, and none was sent or tested tonight.
- Production needs the owner's approval.

## Decisions from the 28 Nov overnight brief
- **Provider:** MSG91, identified from the owner's earlier request (24 Nov). MSG91's documentation pages couldn't be read (they're rendered by JavaScript), so the endpoint and template variable aren't guessed: they come from secrets copied out of the MSG91 dashboard's API sample. If MSG91's sample differs from the request shape below, the adapter has to change before the first QA test.
- **Who handles the OTP:** the brief describes OTP generation, hashed storage, expiry, attempt limits, resend cooldown, single use and replay protection. On 24 Nov the owner asked that these stay in **Supabase Auth**, with no separate OTP system or OTP table. That is kept, because Supabase Auth already provides each of them:
  - it generates the code;
  - it stores only a hash on the user record;
  - the code expires (Auth → Providers → Phone → OTP expiry);
  - a code works once;
  - there's a resend interval (default 60 s) and SMS and verification rate limits (Auth → Rate Limits).
- **What this function adds on top:**
  - signature checks (Standard Webhooks);
  - a timestamp tolerance;
  - a replay guard on `webhook-id`;
  - Indian number normalisation;
  - masked logs (never the OTP, key or full number).
- **Generic responses:** the website now shows the same message, and the same next step, whether or not a number has an account. Supabase's own API still answers differently for unknown numbers (SECURITY_AUDIT M-2), so set a low SMS rate limit before enabling phone login.
- **Placeholder names** are in `.env.example` (names only; real values go in Supabase Edge Function secrets).

## How to add your SMS key later (owner, about 10 minutes)
1. Supabase → project **tcdpbutitfrtunarhxhz (QA)** → Edge Functions → Secrets → add `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_TEMPLATE_VAR` and `MSG91_API_URL`. Type the values there yourself; never paste them in chat, GitHub or Vercel.
2. Auth → Hooks → Send SMS → HTTPS → URL `https://tcdpbutitfrtunarhxhz.supabase.co/functions/v1/send-sms-otp` → **Generate secret**, then save it as the `SEND_SMS_HOOK_SECRET` secret.
3. Auth → Rate Limits: set SMS sent per hour low (for example 30). Auth → Providers → Phone: enable it.

## How to test SMS OTP later (owner, on QA only)
1. Open the QA preview (any Vercel preview of this branch shows the red QA banner).
2. Sign in → Mobile OTP → **Create account** → enter **your own** mobile number → one SMS should arrive with the DLT-approved text.
3. Enter the code → you're signed in. Sign out, then sign in by phone again (a second SMS).
4. In Supabase → Edge Functions → `send-sms-otp` → Logs: you should see only `sent via msg91 to 91******NN`.
5. Try a wrong code (refused) and an email login (still works).
6. Only then decide about production (same steps on `qebdpjzhbqzjbvjqeztl`, with your approval).

## How it works

```
Customer → website → supabase.auth.signInWithOtp({ phone })
         → Supabase Auth creates the OTP (expiry, rate limits and verification stay in Supabase)
         → Send SMS Auth Hook → Edge Function send-sms-otp (checks the signature) → MSG91 → customer's phone
Customer types the code → supabase.auth.verifyOtp({ phone, token, type: "sms" }) → normal Supabase session
```

The function only **delivers** the code Supabase made. It doesn't create, store or check OTPs. It doesn't create tokens or accounts either. Email and password login is unchanged.

## Files

| File | Purpose |
|---|---|
| `supabase/functions/send-sms-otp/index.ts` | Deno entry point: reads secrets, verifies requests with `standardwebhooks@1.0.0` and calls the handler |
| `supabase/functions/send-sms-otp/handler.ts` | Signature check, replay guard, payload checks, Indian mobile check and error format |
| `supabase/functions/send-sms-otp/providers/sms-provider.ts` | Provider interface (swap MSG91 for another provider here) |
| `supabase/functions/send-sms-otp/providers/msg91.ts` | MSG91 adapter |
| `supabase/tests/send-sms-otp.test.mjs` | Offline tests (MSG91 mocked, real Standard Webhooks library) |
| `supabase/config.toml` | `[functions.send-sms-otp] verify_jwt = false` |
| `public/js/store.js` | Phone sign-in no longer creates an account by itself (`shouldCreateUser: false`) |

## Secrets

Set these in Supabase → Edge Functions → Secrets, separately for each project. Never put them in GitHub, Vercel or the website.

| Name | Where it comes from |
|---|---|
| `SEND_SMS_HOOK_SECRET` | Supabase generates it on Auth → Hooks → Send SMS (starts with `v1,whsec_`) |
| `MSG91_AUTH_KEY` | MSG91 dashboard → Authkey |
| `MSG91_TEMPLATE_ID` | MSG91 template ID of the approved OTP template |
| `MSG91_TEMPLATE_VAR` | Name of the template variable that holds the code (as shown in the MSG91 API sample) |
| `MSG91_API_URL` | The `https://` endpoint in MSG91's API sample for sending that template |

**MSG91 details still need checking.** The MSG91 documentation pages couldn't be read when this was built, so the endpoint and variable name aren't hard-coded. Copy them from the API sample MSG91 shows for your template.

The adapter sends an `authkey` header and this request body:

```json
{ "template_id": "...", "short_url": "0", "recipients": [{ "mobiles": "91XXXXXXXXXX", "<MSG91_TEMPLATE_VAR>": "<otp>" }] }
```

It counts a message as delivered only when MSG91 returns HTTP 2xx with `"type": "success"`. **Check this against the MSG91 sample before the first QA test.** If the sample is different, the adapter has to change.

QA and production each get their own secrets. If MSG91 allows it, use a separate MSG91 auth key for QA.

## MSG91 and DLT (India): owner steps

SMS can only be sent in India after DLT registration. The business does this; it isn't a code task.

1. **Principal Entity:** register TaajaMandi on a DLT portal (Jio, Airtel, Vodafone Idea or BSNL). You receive a Principal Entity ID.
2. **Header (sender ID):** register a 6-letter header, for example `TAAJAM`, in the *Service Implicit* (transactional) category.
3. **Content template:** create an OTP template (type Service Implicit) linked to that header. Suggested text:
   `Your TaajaMandi verification code is {#var#}. It is valid for a limited time. Do not share this code with anyone.`
   Once approved, DLT gives you a **DLT template ID**.
4. **MSG91:**
   - Add the Principal Entity ID and the header.
   - Create the SMS template with the same wording and the DLT template ID. Use MSG91's own variable for the code (for example `##OTP##`; use whatever name MSG91 shows).
   - MSG91 gives you a **template ID** → put it in `MSG91_TEMPLATE_ID`. The variable name → `MSG91_TEMPLATE_VAR`.
5. Wait for approval. **No SMS will be delivered until the DLT template is approved and MSG91 shows it as active.**

## Supabase hook setup (QA first: `tcdpbutitfrtunarhxhz`)

1. **Deploy the function:**

   ```
   supabase functions deploy send-sms-otp --project-ref tcdpbutitfrtunarhxhz --no-verify-jwt
   ```

   JWT checking is off because Supabase Auth signs each request with the hook secret instead; the function checks that signature.
2. **Add the hook and secrets:**
   - Go to Auth → **Hooks** → *Send SMS hook* → **HTTPS**.
   - URL: `https://tcdpbutitfrtunarhxhz.supabase.co/functions/v1/send-sms-otp`
   - Click **Generate secret** and save it as the Edge Function secret `SEND_SMS_HOOK_SECRET`.
   - Add the four `MSG91_*` secrets.
3. **Turn on phone sign-in:** Auth → **Sign In / Providers** → **Phone** → enable it.
   - The SMS provider settings on that page aren't used while the hook is on.
   - Keep "Confirm phone" on.
   - Leave OTP expiry and length at Supabase's defaults (6 digits).
4. Save the hook as enabled.

Production uses the same steps with project `qebdpjzhbqzjbvjqeztl` and URL `https://qebdpjzhbqzjbvjqeztl.supabase.co/functions/v1/send-sms-otp`. **Do this only after QA passes and the owner approves.**

### Request and response format (Supabase Send SMS hook)

**Request** (`POST`):
- Headers: `webhook-id`, `webhook-timestamp`, `webhook-signature`.
- Body: `{ "user": { "id": "...", "phone": "91XXXXXXXXXX", ... }, "sms": { "otp": "123456" } }`

**Responses from this function:**

| Case | Status | Message |
|---|---|---|
| Delivered (MSG91 reported success) | 200 | body `{}` |
| Bad or expired signature | 401 | Invalid hook signature |
| Same webhook-id seen again | 409 | Duplicate hook delivery |
| Bad payload | 400 | Malformed hook payload |
| Not an Indian mobile number | 400 | Please use a valid Indian mobile number. |
| Secrets missing | 500 | SMS hook / SMS delivery is not configured |
| MSG91 down, timed out or rate-limited (429) | 503 + `retry-after: 5` | SMS could not be sent right now. Please try again shortly. |
| MSG91 refused the message | 500 | SMS could not be sent. |

Errors use Supabase's format: `{"error":{"http_code":N,"message":"..."}}`.

Logs show only a masked number (`91******10`) and a short reason. They never show the code, the key or the full number.

## Accounts

- **Signing in by phone never creates an account.** A number with no account gets the message "No account uses this mobile number yet. Sign in with email, or choose Create account."
- **Creating an account by phone is a deliberate step:** Create account → Mobile OTP.
- **Existing email customers aren't linked to a phone automatically.** A customer who wants both should add the phone number to their existing account (a later feature), not create a second account.

## Test results (24 Nov 2026, offline, no SMS sent)

| Suite | Result |
|---|---|
| `send-sms-otp.test.mjs`: signature, expired timestamp, replay, malformed payload, invalid number, missing secrets, MSG91 failure and timeout, success, retry | 8/8 pass |
| Storefront (`storefront-tests/run-tests.mjs`), including 5 new phone and email login tests | 103/103 pass |
| Backend (PGlite) | 53/53 pass |
| Razorpay helpers | 10/10 pass |
| vitest | 30/30 pass |
| Policies and PWA | 6/6 pass |

**Not tested yet** (mocked tests only; no real SMS): the real Deno runtime (Deno isn't installed here), the real MSG91 API and real Supabase Auth. The QA test below covers these.

## QA test (after DLT approval and MSG91 setup)

1. Do the setup above on **QA** only.
2. On the QA site, go to Sign in → Mobile OTP → *Create account*, using a phone you control. One SMS should arrive.
3. Enter the code; you should be signed in.
4. Sign out, then sign in again by phone. A second SMS should arrive.
5. Check the Edge Function logs: numbers should appear masked only.
6. Enter a wrong code: you should see an error. Check that email login still works.

## Production (needs separate approval)

1. Deploy the function.
2. Set the production secrets.
3. Add the hook and enable Phone.
4. Send **one** real OTP to the owner's number.

**Rollback:** turn off the Send SMS hook and the Phone provider. Email login isn't affected.
