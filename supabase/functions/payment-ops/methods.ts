// Which payment methods the configured Razorpay account accepts (5 Dec 2026). Pure helper (no Deno or network APIs) so
// it runs in Deno and in Node tests. Input: the body of Razorpay's GET /v1/methods. Output: short customer-facing
// labels, only for methods the account reports as enabled. Unknown or missing data gives an empty list (the website
// then shows a generic "pay online" option instead of guessing).
export function enabledMethodLabels(methods: unknown): string[] {
  if (!methods || typeof methods !== "object") return [];
  const m = methods as Record<string, unknown>;
  const on = (v: unknown): boolean =>
    v === true || (!!v && typeof v === "object" && Object.values(v as Record<string, unknown>).some((x) => x === true || (typeof x === "string" && x.length > 0)));
  const out: string[] = [];
  if (on(m.upi)) out.push("UPI");
  if (on(m.card) || on(m.debit_card) || on(m.credit_card)) out.push("Cards");
  if (on(m.netbanking)) out.push("Net banking");
  if (on(m.wallet)) out.push("Wallets");
  if (on(m.emi) || on(m.cardless_emi)) out.push("EMI");
  if (on(m.paylater)) out.push("Pay later");
  return out;
}
