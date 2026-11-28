// Read-only load test for the QA catalogue API (never production). Simulated users repeatedly load the catalogue
// the way the storefront does. Writes nothing.
//   node scripts/load-test-qa.mjs [levels=50,100,250,500] [requestsPerUser=4]
// Refuses to run against any project other than QA.
import { readFileSync } from "node:fs";

const QA_REF = "tcdpbutitfrtunarhxhz";
const cfg = readFileSync(new URL("../public/env-config.js", import.meta.url), "utf8");
const ref = cfg.match(/"projectRef": "([^"]+)"/)?.[1];
const url = cfg.match(/"supabaseUrl": "([^"]+)"/)?.[1];
const key = cfg.match(/"publishableKey": "([^"]+)"/)?.[1];
if (ref !== QA_REF || !url?.includes(QA_REF)) { console.error("Refusing: env-config.js is not the QA project."); process.exit(1); }

const levels = (process.argv[2] || "50,100,250,500").split(",").map(Number);
const perUser = Number(process.argv[3] || 4);
const H = { apikey: key, Authorization: `Bearer ${key}` };
const scenarios = {
  products: () => fetch(`${url}/rest/v1/products?select=*&is_active=eq.true&order=sort_order`, { headers: H }),
  variants: () => fetch(`${url}/rest/v1/product_variants?select=id,product_id,name,price_paise,is_active&is_active=eq.true`, { headers: H }),
  stock: () => fetch(`${url}/rest/v1/rpc/catalogue_stock`, { method: "POST", headers: { ...H, "content-type": "application/json" }, body: "{}" }),
};
const pct = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(p / 100 * a.length))] : 0;

async function run(users) {
  const lat = [], codes = {}; let errors = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: users }, async () => {
    for (let i = 0; i < perUser; i++) {
      for (const [name, call] of Object.entries(scenarios)) {
        const s = performance.now();
        try { const r = await call(); await r.arrayBuffer(); codes[r.status] = (codes[r.status] || 0) + 1; if (!r.ok) errors++; }
        catch { errors++; codes.network = (codes.network || 0) + 1; }
        lat.push(performance.now() - s);
      }
    }
  }));
  const secs = (performance.now() - t0) / 1000;
  lat.sort((a, b) => a - b);
  return { users, requests: lat.length, seconds: +secs.toFixed(1), rps: +(lat.length / secs).toFixed(1),
    p50: Math.round(pct(lat, 50)), p95: Math.round(pct(lat, 95)), p99: Math.round(pct(lat, 99)),
    errorRate: +(errors / lat.length * 100).toFixed(2), codes };
}
for (const n of levels) { console.log(JSON.stringify(await run(n))); await new Promise((r) => setTimeout(r, 5000)); }
