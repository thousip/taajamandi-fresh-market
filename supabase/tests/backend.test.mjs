// Backend migration tests — run locally against PGlite (Postgres 17 in WASM). Never touches Supabase.
//   SCHEMA_JSON=<schema export>  PGLITE_DIR=<folder containing node_modules/@electric-sql/pglite>  node --test supabase/tests/backend.test.mjs
// SCHEMA_JSON is a schema-only export of the live project (tables, constraints, functions, triggers,
// RLS, policies — no data). Auth is stubbed: auth.uid() reads the request.jwt.claim.sub setting.
// For date rules the trigger's now() is redirected to an optional `test.now` setting (test copy only).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { PGlite } = await import(
  pathToFileURL(
    createRequire(path.join(process.env.PGLITE_DIR, "package.json")).resolve(
      "@electric-sql/pglite",
    ),
  ).href
);
const schema = JSON.parse(readFileSync(process.env.SCHEMA_JSON, "utf8"));
const migDir = path.join(here, "..", "migrations");
const migrations = readdirSync(migDir)
  .filter((f) => f >= "20261118130000")
  .sort()
  .filter((f) => !(process.env.SKIP_MIGRATIONS || "").split(",").includes(f))
  .map((f) => [f, readFileSync(path.join(migDir, f), "utf8")]);
const clock = (sql) =>
  sql.replaceAll(
    "now()",
    "coalesce(nullif(current_setting('test.now', true), '')::timestamptz, now())",
  );

const db = new PGlite();
const U = {
  admin: "a0000000-0000-4000-8000-000000000001",
  cust: "c0000000-0000-4000-8000-000000000001",
  other: "c0000000-0000-4000-8000-000000000002",
  packer: "b0000000-0000-4000-8000-000000000001",
  rider: "d0000000-0000-4000-8000-000000000001",
};
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P = { tomato: id(10), banana: id(11) },
  V = { t1k: id(101), t250: id(102), banana: id(111) };
const ZONE = id(200),
  SLOT = id(300),
  ADDR = id(400),
  ADDR2 = id(401),
  STAFF = id(500);

async function as(uid, fn, { role = null, now = "" } = {}) {
  await db.exec(
    `select set_config('request.jwt.claim.sub', '${uid ?? ""}', false); select set_config('test.now', '${now}', false);`,
  );
  if (role) await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    if (role) await db.exec("reset role");
  }
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const rejects = (p, re) =>
  assert.rejects(p, (e) => {
    assert.match(e.message, re);
    return true;
  });

async function order({ date = "2026-12-01", type = "advance", slot = SLOT, now = "" } = {}) {
  await db.exec(`insert into public.carts(user_id) values ('${U.cust}') on conflict do nothing;`);
  const cart = await one(`select id from public.carts where user_id=$1`, [U.cust]);
  await db.query(`delete from public.cart_items where cart_id=$1`, [cart.id]);
  await db.query(`insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,2)`, [
    cart.id,
    V.t1k,
  ]);
  return as(
    null,
    async () =>
      (
        await one(`select public.create_order_from_cart($1,$2,$3,$4,'cod',null,$5::date,$6) r`, [
          U.cust,
          ADDR,
          ZONE,
          slot,
          date,
          type,
        ])
      ).r,
    { now },
  );
}
const status = async (oid) =>
  (await one(`select status from public.orders where id=$1`, [oid])).status;
const admin = (oid, s, reason = null, now = "") =>
  as(
    null,
    () => one(`select public.admin_update_order_status($1,$2,$3,$4) r`, [U.admin, oid, s, reason]),
    { now },
  );
const checkItem = (itemId, s, qty = null, note = null) =>
  as(
    U.packer,
    () => one(`select public.packer_check_item($1,$2,$3,$4) r`, [itemId, s, qty, note]),
    {
      role: "authenticated",
    },
  );
const itemsOf = async (oid) =>
  (await db.query(`select id from public.order_items where order_id=$1 order by id`, [oid])).rows;
// "packed" mirrors the staff app: every item is checked as packed first, then the order is packed.
const packer = async (oid, s) => {
  if (s === "packed") for (const it of await itemsOf(oid)) await checkItem(it.id, "packed");
  return one(`select public.packer_update_order_status($1,$2,$3) r`, [U.packer, oid, s]);
};
const rider = (aid, s, note = null) =>
  one(`select public.delivery_update_assignment($1,$2,$3,$4) r`, [U.rider, aid, s, note]);
const assign = (oid) =>
  one(
    `insert into public.delivery_assignments(order_id, delivery_staff_id, status, assigned_by) values ($1,$2,'assigned',$3)
  on conflict (order_id) do update set delivery_staff_id=excluded.delivery_staff_id, status='assigned' returning id`,
    [oid, STAFF, U.admin],
  );

before(async () => {
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema private;`);
  await db.exec(schema.tables);
  const cons = schema.constraints.split("\n");
  await db.exec(cons.filter((l) => !l.includes("FOREIGN KEY")).join("\n"));
  await db.exec(cons.filter((l) => l.includes("FOREIGN KEY")).join("\n"));
  await db.exec(clock(schema.functions));
  await db.exec(schema.triggers);
  await db.exec(schema.rls);
  await db.exec(schema.policies);
  await db.exec(`grant usage on schema public, private, auth to anon, authenticated, service_role;
    grant select, insert, update, delete on all tables in schema public to anon, authenticated, service_role;
    grant execute on all functions in schema private to authenticated;
    -- like Supabase: tables created later by migrations get the same default grants (RLS still applies)
    alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;`);
  for (const [name, sql] of migrations) {
    try {
      await db.exec(clock(sql));
    } catch (e) {
      throw new Error(`${name}: ${e.message}`);
    }
  }
  // 2 Dec 2026: tests written before auto-confirmation run with it off; the AC tests switch it on.
  await db.exec(`update public.store_settings set value = '{"value": false}' where key = 'auto_confirm_orders'`);
  await db.exec(`
    insert into auth.users(id) values ('${U.admin}'),('${U.cust}'),('${U.other}'),('${U.packer}'),('${U.rider}');
    insert into public.profiles(id, full_name) select id, 'Test ' || left(id::text, 4) from auth.users;
    insert into public.user_roles(user_id, role) values ('${U.admin}','admin'),('${U.packer}','packer_staff'),('${U.rider}','delivery_staff'),('${U.cust}','customer');
    insert into public.categories(id, name, slug) values ('${id(1)}','Veg','veg');
    insert into public.products(id, category_id, name, slug, unit_type) values ('${P.tomato}','${id(1)}','Tomato','tomato','weight'),('${P.banana}','${id(1)}','Banana','banana','piece');
    insert into public.product_variants(id, product_id, name, quantity, unit, price_paise, is_default) values
      ('${V.t1k}','${P.tomato}','1 kg',1,'kg',4000,true),('${V.t250}','${P.tomato}','250 g',250,'g',1000,false),('${V.banana}','${P.banana}','1 dozen',1,'pack',6000,true);
    insert into public.delivery_zones(id, name, areas, delivery_fee_paise, minimum_order_paise, is_active) values ('${ZONE}','Lingampally',array['Lingampally'],0,0,true);
    insert into public.delivery_slots(id, zone_id, label, starts_at, ends_at, max_orders, is_active) values ('${SLOT}','${ZONE}','Morning','06:00','10:00',2,true);
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${ADDR}','${U.cust}','Test','9000000002','1 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056),
             ('${ADDR2}','${U.other}','Other','9000000003','2 Test St','BHEL','Hyderabad','Telangana','',17.53,78.3056);
    insert into public.delivery_staff(id, user_id, display_name, is_active, is_available) values ('${STAFF}','${U.rider}','Rider',true,true);`);
});

test("booking before 1 Dec: advance only, 1 Dec or later", async () => {
  const pre = "2026-11-18 10:00+05:30";
  const ok = await order({ date: "2026-12-01", now: pre });
  assert.equal(ok.delivery_date, "2026-12-01");
  const later = await order({ date: "2026-12-09", slot: null, now: pre });
  assert.equal(later.delivery_type, "advance");
  await rejects(order({ date: "2026-11-25", slot: null, now: pre }), /1 December/);
  await rejects(
    order({ date: "2026-11-18", type: "same_day", slot: null, now: pre }),
    /1 December/,
  );
  await db.exec(`delete from public.cart_items`);
});

test("booking from 1 Dec: same-day today, advance future; IST midnight boundary", async () => {
  const dec1 = "2026-12-01 08:00+05:30";
  assert.equal(
    (await order({ date: "2026-12-01", type: "same_day", slot: null, now: dec1 })).delivery_type,
    "same_day",
  );
  await rejects(order({ date: "2026-12-01", type: "advance", slot: null, now: dec1 }), /future/);
  await rejects(order({ date: "2026-12-02", type: "same_day", slot: null, now: dec1 }), /today/);
  await db.exec(`delete from public.cart_items`);
  // 23:59 IST on 30 Nov is still pre-launch even though UTC is already 18:29 on 30 Nov
  await rejects(
    order({ date: "2026-11-30", type: "same_day", slot: null, now: "2026-11-30 23:59+05:30" }),
    /1 December/,
  );
  await db.exec(`delete from public.cart_items`);
  // year rollover
  assert.equal(
    (await order({ date: "2027-01-01", slot: null, now: "2026-12-31 22:00+05:30" })).delivery_date,
    "2027-01-01",
  );
});

test("slot capacity and expired same-day slot", async () => {
  const pre = "2026-11-18 10:00+05:30";
  await order({ date: "2026-12-03", now: pre });
  const second = await order({ date: "2026-12-03", now: pre });
  await rejects(order({ date: "2026-12-03", now: pre }), /slot is full/);
  await db.exec(`delete from public.cart_items`);
  assert.ok(await order({ date: "2026-12-04", now: pre }), "other date has space");
  await admin(second.order_id, "cancelled", "customer request", pre);
  assert.ok(await order({ date: "2026-12-03", now: pre }), "cancellation frees the place");
  await rejects(
    order({ date: "2026-12-05", type: "same_day", now: "2026-12-05 11:00+05:30" }),
    /already ended/,
  );
  await db.exec(`delete from public.cart_items`);
});

test("status update is not blocked after the delivery date has passed (old trigger bug)", async () => {
  const o = await order({ date: "2026-12-01", slot: null, now: "2026-11-18 10:00+05:30" });
  assert.equal(
    (await admin(o.order_id, "confirmed", null, "2026-12-10 10:00+05:30")).r.status,
    "confirmed",
  );
});

test("full lifecycle: confirm → pack → assign → accept → pickup → fail → reassign → deliver (supplier-fulfilled)", async () => {
  const o = await order({ date: "2026-12-02", slot: null, now: "2026-11-18 10:00+05:30" });
  const oid = o.order_id;
  await rejects(packer(oid, "processing"), /until the store confirms/);
  await rejects(assign(oid), /Only packed orders/);
  await admin(oid, "confirmed");
  await rejects(packer(oid, "packed"), /Start packing/);
  await packer(oid, "processing");
  assert.equal((await packer(oid, "processing")).r.unchanged, true, "duplicate start is a no-op");
  await rejects(admin(oid, "out_for_delivery"), /packed before dispatch/);
  await packer(oid, "packed");
  const a = await assign(oid);
  await rejects(rider(a.id, "picked_up"), /Accept the assignment/);
  await rider(a.id, "accepted");
  await rider(a.id, "picked_up");
  assert.equal(await status(oid), "out_for_delivery");
  await rejects(rider(a.id, "failed"), /reason is required/);
  await rider(a.id, "failed", "Customer not reachable");
  assert.equal(await status(oid), "packed", "failed delivery returns order for reassignment");
  const a2 = await assign(oid);
  assert.equal(a2.id, a.id, "one assignment row per order (no duplicates)");
  await rider(a.id, "accepted");
  await rider(a.id, "picked_up");
  await rejects(admin(oid, "delivered"), /Give a reason/);
  const before = await one(
    `select quantity_on_hand, quantity_reserved from public.inventory where variant_id=$1`,
    [V.t1k],
  );
  await rider(a.id, "delivered", "Handed over");
  assert.equal(await status(oid), "delivered");
  assert.deepEqual(
    await one(
      `select quantity_on_hand, quantity_reserved from public.inventory where variant_id=$1`,
      [V.t1k],
    ),
    before,
    "supplier line: no stock change",
  );
  assert.equal(
    (
      await one(
        `select count(*)::int n from public.inventory_transactions where reference_id=$1 and transaction_type='sale' and quantity_delta=0`,
        [oid],
      )
    ).n,
    1,
  );
  const pay = await one(
    `select o.payment_status, p.status from public.orders o join public.payments p on p.order_id=o.id where o.id=$1`,
    [oid],
  );
  assert.deepEqual(pay, { payment_status: "paid", status: "captured" });
  assert.equal((await rider(a.id, "delivered")).r.unchanged, true, "repeat delivered is a no-op");
  assert.equal(
    (
      await one(
        `select count(*)::int n from public.inventory_transactions where reference_id=$1 and transaction_type='sale'`,
        [oid],
      )
    ).n,
    1,
    "no double deduction",
  );
  await rejects(admin(oid, "cancelled"), /already closed/);
  assert.ok(
    (await one(`select count(*)::int n from public.audit_logs where entity_id=$1`, [oid])).n >= 8,
    "audit trail written",
  );
});

test("warehouse-reserved stock is deducted exactly once and never goes negative", async () => {
  const o = await order({ date: "2026-12-02", slot: null, now: "2026-11-18 10:00+05:30" });
  await db.query(
    `update public.inventory set quantity_on_hand=5, quantity_reserved=2 where variant_id=$1`,
    [V.t1k],
  );
  await admin(o.order_id, "confirmed");
  await packer(o.order_id, "processing");
  await packer(o.order_id, "packed");
  const a = await assign(o.order_id);
  await rider(a.id, "accepted");
  await rider(a.id, "picked_up");
  await rider(a.id, "delivered");
  assert.deepEqual(
    await one(
      `select quantity_on_hand::int h, quantity_reserved::int r from public.inventory where variant_id=$1`,
      [V.t1k],
    ),
    { h: 3, r: 0 },
  );
});

test("another rider cannot update someone else's assignment", async () => {
  await db.exec(`insert into auth.users(id) values ('${id(600)}'); insert into public.user_roles(user_id, role) values ('${id(600)}','delivery_staff');
    insert into public.delivery_staff(id, user_id, display_name, is_active) values ('${id(601)}','${id(600)}','Other rider',true);`);
  const o = await order({ date: "2026-12-02", slot: null, now: "2026-11-18 10:00+05:30" });
  await admin(o.order_id, "confirmed");
  await packer(o.order_id, "processing");
  await packer(o.order_id, "packed");
  const a = await assign(o.order_id);
  await rejects(
    one(`select public.delivery_update_assignment($1,$2,'accepted',null)`, [id(600), a.id]),
    /not found/,
  );
});

test("bargain: validation, counter-offer acceptance, admin decisions, no side effects", async () => {
  const counts = async () =>
    one(
      `select (select count(*) from public.orders)::int o, (select count(*) from public.inventory_transactions)::int t, (select price_paise from public.product_variants where id='${V.t1k}') p`,
    );
  const start = await counts();
  const submit = (v, kg, paise) =>
    as(
      U.cust,
      () => one(`select public.submit_bargain_request($1,$2,$3,'bulk for shop') r`, [v, kg, paise]),
      { role: "authenticated" },
    );
  await rejects(submit(V.t1k, 4.5, 15000), /5–50 kg/);
  await rejects(submit(V.t1k, 50.5, 15000), /5–50 kg/);
  await rejects(submit(V.t1k, 5.25, 15000), /0\.5 kg steps/);
  await rejects(submit(V.banana, 10, 15000), /sold by weight/);
  const r = (await submit(V.t250, 12.5, 45000)).r;
  assert.equal(r.regular_estimate_paise, 50000, "250 g at ₹10 → ₹40/kg × 12.5 kg");
  await rejects(
    as(U.cust, () => one(`select public.admin_respond_bargain($1,'approve')`, [r.id]), {
      role: "authenticated",
    }),
    /Admin access/,
  );
  const adminAct = (...a) =>
    as(
      U.admin,
      () => one(`select public.admin_respond_bargain($1,$2,$3,$4,$5::timestamptz) r`, a),
      { role: "authenticated" },
    );
  await rejects(adminAct(r.id, "counter", 47000, null, null), /future expiry/);
  await rejects(adminAct(r.id, "reject", null, null, null), /reason/);
  await adminAct(r.id, "counter", 47000, "Best we can do", "2099-01-01T00:00:00Z");
  const accept = await as(
    U.cust,
    () => one(`select public.respond_bargain_request($1,'accept') r`, [r.id]),
    { role: "authenticated" },
  );
  assert.equal(accept.r.status, "accepted");
  const row = await one(
    `select agreed_total_paise, status from public.bargain_requests where id=$1`,
    [r.id],
  );
  assert.deepEqual(row, { agreed_total_paise: 47000, status: "accepted" });
  const hist = (
    await db.query(
      `select action from public.bargain_offer_history where bargain_request_id=$1 order by created_at, action`,
      [r.id],
    )
  ).rows.map((x) => x.action);
  assert.deepEqual(hist.sort(), ["accepted", "countered", "submitted"]);
  const r2 = (await submit(V.t1k, 5, 18000)).r;
  await adminAct(r2.id, "reject", null, "Too low", null);
  await rejects(
    as(U.cust, () => one(`select public.respond_bargain_request($1,'accept')`, [r2.id]), {
      role: "authenticated",
    }),
    /no counter-offer/,
  );
  // expired counter-offer cannot be accepted
  const r3 = (await submit(V.t1k, 6, 20000)).r;
  await db.query(
    `update public.bargain_requests set status='countered', counter_total_paise=22000, expires_at=now() - interval '1 minute' where id=$1`,
    [r3.id],
  );
  assert.equal(
    (
      await as(U.cust, () => one(`select public.respond_bargain_request($1,'accept') r`, [r3.id]), {
        role: "authenticated",
      })
    ).r.status,
    "expired",
  );
  assert.deepEqual(
    await counts(),
    start,
    "no orders, stock movements or price changes from bargaining",
  );
});

test("RLS: customers see only their own bargains and roles; anon cannot submit", async () => {
  const theirs = await as(U.other, () => db.query(`select id from public.bargain_requests`), {
    role: "authenticated",
  });
  assert.equal(theirs.rows.length, 0);
  const mine = await as(U.cust, () => db.query(`select id from public.bargain_requests`), {
    role: "authenticated",
  });
  assert.ok(mine.rows.length >= 3);
  const adminSees = await as(U.admin, () => db.query(`select id from public.bargain_requests`), {
    role: "authenticated",
  });
  assert.equal(adminSees.rows.length, mine.rows.length);
  const roles = await as(U.cust, () => db.query(`select user_id, role from public.user_roles`), {
    role: "authenticated",
  });
  assert.deepEqual(roles.rows, [{ user_id: U.cust, role: "customer" }]);
  await rejects(
    as(
      U.cust,
      () => db.query(`insert into public.user_roles(user_id, role) values ('${U.cust}','admin')`),
      { role: "authenticated" },
    ),
    /row-level security/,
  );
  await rejects(
    as(null, () => db.query(`select public.submit_bargain_request('${V.t1k}', 5, 100)`), {
      role: "anon",
    }),
    /permission denied/,
  );
  await rejects(
    as(
      U.cust,
      () =>
        db.query(`insert into public.bargain_requests(user_id, product_id, variant_id, product_name, variant_name, quantity_kg, rate_per_kg_paise, regular_estimate_paise, offer_total_paise)
    values ('${U.cust}','${P.tomato}','${V.t1k}','x','x',5,1,1,1)`),
      { role: "authenticated" },
    ),
    /permission denied|row-level security/,
  );
});

// ---------------------------------------------------------------- staff apps (20261118150000)
async function twoItemOrder() {
  const cart = await one(`select id from public.carts where user_id=$1`, [U.cust]);
  await db.query(`delete from public.cart_items where cart_id=$1`, [cart.id]);
  await db.query(
    `insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,1),($1,$3,4)`,
    [cart.id, V.t1k, V.t250],
  );
  const r = await as(
    null,
    async () =>
      (
        await one(
          `select public.create_order_from_cart($1,$2,$3,null,'cod',null,'2026-12-02'::date,'advance') r`,
          [U.cust, ADDR, ZONE],
        )
      ).r,
    { now: "2026-11-18 10:00+05:30" },
  );
  return r.order_id;
}

test("packing checklist: every item must be checked; shortages need a reason; all-unavailable blocked", async () => {
  const oid = await twoItemOrder();
  const [a, b] = await itemsOf(oid);
  await admin(oid, "confirmed");
  await rejects(checkItem(a.id, "packed"), /Start packing/);
  await one(`select public.packer_update_order_status($1,$2,'processing')`, [U.packer, oid]);
  await checkItem(a.id, "packed", 0.98, "weighed light");
  await rejects(
    one(`select public.packer_update_order_status($1,$2,'packed')`, [U.packer, oid]),
    /Check every item/,
  );
  await rejects(checkItem(b.id, "unavailable"), /Say why/);
  await rejects(checkItem(b.id, "packed", -1), /weighed quantity/);
  await checkItem(b.id, "unavailable", null, "Supplier short");
  const done = await one(`select public.packer_update_order_status($1,$2,'packed') r`, [
    U.packer,
    oid,
  ]);
  assert.equal(done.r.unavailable_items, 1);
  assert.equal(
    (
      await one(
        `select count(*)::int n from public.audit_logs where entity_id=$1 and action='packing_item_unavailable'`,
        [oid],
      )
    ).n,
    1,
  );
  assert.deepEqual(
    await one(
      `select status, weighed_quantity::float w from public.order_item_checks where order_item_id=$1`,
      [a.id],
    ),
    { status: "packed", w: 0.98 },
  );
  await rejects(checkItem(a.id, "clear"), /Start packing/, "checks are frozen once packed");

  const oid2 = await twoItemOrder();
  await admin(oid2, "confirmed");
  await one(`select public.packer_update_order_status($1,$2,'processing')`, [U.packer, oid2]);
  for (const it of await itemsOf(oid2)) await checkItem(it.id, "unavailable", null, "Out of stock");
  await rejects(
    one(`select public.packer_update_order_status($1,$2,'packed')`, [U.packer, oid2]),
    /No items could be packed/,
  );
});

test("packer queue: packers only, item ids and checks included, no customer contact details", async () => {
  const q = (
    await as(U.packer, () => one(`select public.packer_queue() q`), { role: "authenticated" })
  ).q;
  assert.ok(Array.isArray(q) && q.length > 0);
  const json = JSON.stringify(q);
  assert.ok(
    !/9000000002|recipient_name|1 Test St|"phone"/.test(json),
    "no phone, name or street address",
  );
  assert.ok(q.every((o) => ["pending", "confirmed", "processing", "packed"].includes(o.status)));
  assert.ok(q.some((o) => o.items.some((i) => i.id && "check" in i)));
  await rejects(
    as(U.cust, () => one(`select public.packer_queue()`), { role: "authenticated" }),
    /Packer access required/,
  );
  await rejects(
    as(U.rider, () => one(`select public.packer_queue()`), { role: "authenticated" }),
    /Packer access required/,
  );
  const custChecks = await as(U.cust, () => db.query(`select * from public.order_item_checks`), {
    role: "authenticated",
  });
  assert.equal(custChecks.rows.length, 0, "customers cannot read packing checks");
  await rejects(
    as(
      U.packer,
      () =>
        db.query(
          `insert into public.order_item_checks(order_item_id, order_id, status) select id, order_id, 'packed' from public.order_items limit 1`,
        ),
      { role: "authenticated" },
    ),
    /permission denied/,
  );
});

test("rider: decline needs a reason and only before accepting; history lists own completed work", async () => {
  const oid = await twoItemOrder();
  await admin(oid, "confirmed");
  await packer(oid, "processing");
  await packer(oid, "packed");
  const a = await assign(oid);
  const decline = (reason) =>
    as(U.rider, () => one(`select public.delivery_decline_assignment($1,$2) r`, [a.id, reason]), {
      role: "authenticated",
    });
  await rejects(decline("  "), /reason/);
  assert.equal((await decline("Bike puncture")).r.status, "reassigned");
  assert.equal(await status(oid), "packed", "order stays packed for reassignment");
  await rejects(decline("again"), /Only new assignments/);
  await assign(oid); // admin reassigns (same row, status back to assigned)
  await rider(a.id, "accepted");
  await rejects(decline("too late"), /Only new assignments/);
  await rider(a.id, "picked_up");
  await rider(a.id, "delivered");
  const h = (
    await as(U.rider, () => one(`select public.delivery_my_history() h`), { role: "authenticated" })
  ).h;
  assert.ok(h.some((x) => x.status === "delivered" && x.order_number && x.total_paise > 0));
  assert.ok(
    !/9000000002|recipient_name|1 Test St/.test(JSON.stringify(h)),
    "history has no customer contact details",
  );
  await rejects(
    as(U.packer, () => one(`select public.delivery_my_history()`), { role: "authenticated" }),
    /Delivery staff access/,
  );
});

test("cart quantity limit: new lines over 50 refused; an old oversized line blocks checkout until fixed", async () => {
  // Pin the clock (like the other booking tests) so the 1 Dec advance date stays in the future whatever today is.
  await db.exec(`select set_config('test.now', '2026-11-18 10:00+05:30', false)`);
  await db.exec(`insert into public.carts(user_id) values ('${U.cust}') on conflict do nothing;`);
  const cart = await one(`select id from public.carts where user_id=$1`, [U.cust]);
  await db.query(`delete from public.cart_items where cart_id=$1`, [cart.id]);
  await rejects(
    db.query(`insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,51)`, [cart.id, V.t250]),
    /cart_items_quantity_max/,
  );
  // Recreate the production situation: a row written before the limit existed (constraint is NOT VALID).
  await db.exec(`alter table public.cart_items drop constraint cart_items_quantity_max;`);
  await db.query(`insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,303872)`, [cart.id, V.t250]);
  await db.exec(`alter table public.cart_items add constraint cart_items_quantity_max check (quantity <= 50) not valid;`);
  const before = (await one(`select count(*)::int n from public.orders`)).n;
  await rejects(
    one(`select public.create_order_from_cart($1,$2,$3,null,'cod',null,'2026-12-01'::date,'advance') r`, [U.cust, ADDR, ZONE]),
    /above the limit of 50/,
  );
  assert.equal((await one(`select count(*)::int n from public.orders`)).n, before, "no order created");
  await rejects(
    db.query(`update public.cart_items set quantity = 303873 where cart_id=$1`, [cart.id]),
    /cart_items_quantity_max/,
  );
  await db.query(`update public.cart_items set quantity = 50 where cart_id=$1`, [cart.id]);
  const r = (await one(
    `select public.create_order_from_cart($1,$2,$3,null,'cod',null,'2026-12-01'::date,'advance') r`,
    [U.cust, ADDR, ZONE],
  )).r;
  assert.equal(r.status, "pending");
  assert.equal(r.total_paise, 50 * 1000);
});

// The schema export carries no grants, so only the 8-argument version (whose grants the migrations
// set explicitly) can be checked here. The 6-argument version was verified live: service_role only.
test("create_order_from_cart (8 args): only service_role may execute", async () => {
  for (const sig of ["public.create_order_from_cart(uuid,uuid,uuid,uuid,text,text,date,text)"]) {
    const p = await one(
      `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`,
      [sig],
    );
    assert.deepEqual(p, { a: false, u: false, s: true }, sig);
  }
});

// ---------------- Phase 1C: audited staff-role functions ----------------
const MANAGER = "e0000000-0000-4000-8000-000000000001";
const grant = (actor, user, role) =>
  one(`select public.admin_grant_staff_role($1,$2,$3) r`, [actor, user, role]).then((x) => x.r);
const revoke = (actor, user, role, reason = null) =>
  one(`select public.admin_revoke_staff_role($1,$2,$3,$4) r`, [actor, user, role, reason]).then((x) => x.r);
const rolesOf = async (uid) =>
  (await db.query(`select role from public.user_roles where user_id=$1 order by role`, [uid])).rows.map((r) => r.role);
const auditFor = async (uid, action) =>
  (await db.query(`select actor_id, metadata from public.audit_logs where entity_id=$1 and action=$2 order by created_at`, [uid, action])).rows;

test("staff roles: only admins grant packer/delivery roles, each grant audited in the same transaction", async () => {
  await db.exec(`insert into auth.users(id) values ('${MANAGER}') on conflict do nothing;
    insert into public.user_roles(user_id, role) values ('${MANAGER}','manager') on conflict do nothing;`);
  const r = await grant(U.admin, U.other, "packer_staff");
  assert.deepEqual(r, { user_id: U.other, role: "packer_staff", granted: true });
  assert.ok((await rolesOf(U.other)).includes("packer_staff"));
  let audit = await auditFor(U.other, "staff_role_granted");
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_id, U.admin);
  assert.deepEqual(audit[0].metadata, { role: "packer_staff", already_had_role: false });
  // repeat grant: no duplicate role, still audited
  assert.equal((await grant(U.admin, U.other, "packer_staff")).granted, false);
  assert.equal((await rolesOf(U.other)).filter((x) => x === "packer_staff").length, 1);
  assert.equal((await auditFor(U.other, "staff_role_granted")).length, 2);
  // managers, packers, riders and customers cannot grant
  for (const actor of [MANAGER, U.packer, U.rider, U.cust])
    await rejects(grant(actor, U.other, "delivery_staff"), /Admin access required/);
  // nobody can grant privileged roles through the function
  for (const role of ["admin", "manager", "inventory_staff", "customer", "superuser"])
    await rejects(grant(U.admin, U.other, role), /Only packer or delivery staff/);
  await rejects(grant(U.admin, "f0000000-0000-4000-8000-000000000009", "packer_staff"), /Account not found/);
  assert.deepEqual(await rolesOf(U.other), ["packer_staff"]);
});

test("staff roles: revoke is admin-only, audited, and blocked while a rider has open deliveries", async () => {
  await rejects(revoke(MANAGER, U.other, "packer_staff"), /Admin access required/);
  const r = await revoke(U.admin, U.other, "packer_staff", "Left the team");
  assert.deepEqual(r, { user_id: U.other, role: "packer_staff", revoked: true });
  assert.deepEqual(await rolesOf(U.other), []);
  const audit = await auditFor(U.other, "staff_role_revoked");
  assert.deepEqual(audit.at(-1).metadata, { role: "packer_staff", had_role: true, reason: "Left the team" });
  await rejects(revoke(U.admin, U.admin, "admin"), /Only packer or delivery staff/);
  // rider with an open assignment cannot be removed
  const o = await order({ date: "2026-12-03", slot: null, now: "2026-11-18 10:00+05:30" });
  await admin(o.order_id, "confirmed");
  await packer(o.order_id, "processing");
  await packer(o.order_id, "packed");
  await assign(o.order_id);
  await rejects(revoke(U.admin, U.rider, "delivery_staff"), /Reassign this person's \d+ open deliveries/);
  assert.ok((await rolesOf(U.rider)).includes("delivery_staff"));
  await db.query(`update public.delivery_assignments set status='reassigned' where delivery_staff_id=$1 and status in ('assigned','accepted','picked_up')`, [STAFF]);
  assert.equal((await revoke(U.admin, U.rider, "delivery_staff", "test")).revoked, true);
  assert.equal((await one(`select is_active from public.delivery_staff where user_id=$1`, [U.rider])).is_active, false);
  // restore the rider for any later tests
  await grant(U.admin, U.rider, "delivery_staff");
  await db.query(`update public.delivery_staff set is_active=true, is_available=true where user_id=$1`, [U.rider]);
});

test("staff role functions: only service_role may execute (no client can call them)", async () => {
  for (const sig of [
    "public.admin_grant_staff_role(uuid,uuid,text)",
    "public.admin_revoke_staff_role(uuid,uuid,text,text)",
  ]) {
    const p = await one(
      `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`,
      [sig],
    );
    assert.deepEqual(p, { a: false, u: false, s: true }, sig);
  }
  // and signed-in users still cannot write user_roles directly (RLS)
  await rejects(
    as(U.cust, () => db.query(`insert into public.user_roles(user_id, role) values ($1,'packer_staff')`, [U.cust]), { role: "authenticated" }),
    /row-level security|permission denied/,
  );
});

// ---------------- Phase 1D: per-size availability ----------------
const setAvail = (actor, variant, available, reason = "test") =>
  one(`select public.admin_set_variant_availability($1,$2,$3,$4) r`, [actor, variant, available, reason]).then((x) => x.r);
const logFor = async (variant) =>
  (await db.query(`select is_available, reason, changed_by from public.variant_availability_log where variant_id=$1 order by created_at, id`, [variant])).rows;

test("availability: sizes default to available; admin/manager change it with a reason; history + audit written", async () => {
  const d = await one(`select bool_and(is_available) all_available, count(*) n from public.product_variants`);
  assert.equal(d.all_available, true);
  await db.exec(`insert into auth.users(id) values ('${MANAGER}') on conflict do nothing;
    insert into public.user_roles(user_id, role) values ('${MANAGER}','manager') on conflict do nothing;`);
  const r = await setAvail(U.admin, V.t250, false, "Supplier short");
  assert.deepEqual(r, { variant_id: V.t250, is_available: false, unchanged: false });
  assert.deepEqual(await logFor(V.t250), [{ is_available: false, reason: "Supplier short", changed_by: U.admin }]);
  const audit = await one(`select actor_id, metadata from public.audit_logs where action='variant_availability_changed' and entity_id=$1`, [V.t250]);
  assert.equal(audit.actor_id, U.admin);
  assert.deepEqual(audit.metadata, { is_available: false, previous: true, reason: "Supplier short" });
  // same state again: no new history row
  assert.equal((await setAvail(U.admin, V.t250, false, "again")).unchanged, true);
  assert.equal((await logFor(V.t250)).length, 1);
  // manager may change it back
  assert.equal((await setAvail(MANAGER, V.t250, true, "Back in stock")).is_available, true);
  assert.equal((await logFor(V.t250)).length, 2);
  // refusals
  for (const actor of [U.packer, U.rider, U.cust]) await rejects(setAvail(actor, V.t250, false), /Admin access required/);
  await rejects(setAvail(U.admin, V.t250, false, "  "), /Give a reason/);
  await rejects(setAvail(U.admin, id(999), false), /Size not found/);
});

test("availability: a direct table edit by an admin is still logged (trigger), with the admin as author", async () => {
  await as(U.admin, () => db.query(`update public.product_variants set is_available=false where id=$1`, [V.banana]), { role: "authenticated" });
  const rows = await logFor(V.banana);
  assert.deepEqual(rows, [{ is_available: false, reason: null, changed_by: U.admin }]);
  // a customer cannot change availability directly (RLS: admin/manager only)
  const res = await as(U.cust, () => db.query(`update public.product_variants set is_available=true where id=$1 returning id`, [V.banana]), { role: "authenticated" });
  assert.equal(res.rows.length, 0);
  assert.equal((await one(`select is_available from public.product_variants where id=$1`, [V.banana])).is_available, false);
  await setAvail(U.admin, V.banana, true, "restore");
});

test("availability: checkout refuses a size marked unavailable after it was put in the basket", async () => {
  await setAvail(U.admin, V.t1k, false, "Supplier short");
  await rejects(order({ date: "2026-12-04", slot: null, now: "2026-11-18 10:00+05:30" }), /Tomato \(1 kg\) is no longer available today/);
  // basket kept so the customer can remove the line
  const left = await one(`select count(*)::int n from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [U.cust]);
  assert.equal(left.n, 1);
  await setAvail(U.admin, V.t1k, true, "Back");
  const ok = await order({ date: "2026-12-04", slot: null, now: "2026-11-18 10:00+05:30" });
  assert.ok(ok.order_id);
});

test("availability: history is admin/manager-only; nobody writes it directly; the function is server-only", async () => {
  const count = (uid, role) => as(uid, async () => Number((await one(`select count(*) n from public.variant_availability_log`)).n), { role });
  assert.ok((await count(U.admin, "authenticated")) > 0);
  assert.ok((await count(MANAGER, "authenticated")) > 0);
  assert.equal(await count(U.cust, "authenticated"), 0);
  assert.equal(await count(U.packer, "authenticated"), 0);
  await rejects(as(null, () => db.query(`select count(*) from public.variant_availability_log`), { role: "anon" }), /permission denied/);
  await rejects(
    as(U.admin, () => db.query(`insert into public.variant_availability_log(variant_id, is_available) values ($1,false)`, [V.t1k]), { role: "authenticated" }),
    /permission denied|row-level security/,
  );
  const p = await one(
    `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`,
    ["public.admin_set_variant_availability(uuid,uuid,boolean,text)"],
  );
  assert.deepEqual(p, { a: false, u: false, s: true });
});

// =====================================================================================================
// Overnight build: banners, support, favourites, promotions, memberships, purchasing, audit guarantees
// =====================================================================================================
const NOW = "2026-11-18 10:00+05:30"; // before 1 Dec: advance orders on/after 1 Dec are valid
const ZONE_FEE = id(201);
const NEWBIE = "f0000000-0000-4000-8000-000000000011", ADDR_NEW = id(402);
async function cartOf(user, lines) {
  await db.query(`insert into public.carts(user_id) values ($1) on conflict do nothing`, [user]);
  const c = await one(`select id from public.carts where user_id=$1`, [user]);
  await db.query(`delete from public.cart_items where cart_id=$1`, [c.id]);
  for (const [variant, qty] of Object.entries(lines))
    await db.query(`insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,$3)`, [c.id, variant, qty]);
  return c.id;
}
async function place(user, addr, lines, { zone = ZONE, date = "2026-12-03", expected = null, v2 = false, now = NOW } = {}) {
  await cartOf(user, lines);
  return as(null, async () => {
    const sql = v2
      ? `select public.create_order_from_cart_v2($1,$2,$3,null,'cod',null,$4::date,'advance',$5) r`
      : `select public.create_order_from_cart($1,$2,$3,null,'cod',null,$4::date,'advance') r`;
    return (await one(sql, v2 ? [user, addr, zone, date, expected] : [user, addr, zone, date])).r;
  }, { now });
}
const itemsOfOrder = async (oid) =>
  (await db.query(`select variant_id, quantity::int q, unit_price_paise p, line_total_paise t, promo_type from public.order_items where order_id=$1 order by promo_type nulls last, unit_price_paise`, [oid])).rows;
const asUser = (uid, sql, params = []) => as(uid, () => db.query(sql, params), { role: "authenticated", now: NOW });
const mustAffect = (p) => p.then((r) => { if (!r.rows.length) throw new Error("row-level security: no rows changed"); return r; });

test("overnight setup: fee-charging zone and a brand-new customer for promotion tests", async () => {
  await db.exec(`
    insert into public.delivery_zones(id, name, areas, delivery_fee_paise, minimum_order_paise, is_active) values ('${ZONE_FEE}','Paid zone',array['Paid'],3000,0,true);
    insert into auth.users(id) values ('${NEWBIE}');
    insert into public.profiles(id, full_name) values ('${NEWBIE}','New Customer');
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${ADDR_NEW}','${NEWBIE}','New','9000000009','9 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056);`);
  assert.equal((await one(`select count(*)::int n from public.delivery_zones where id=$1`, [ZONE_FEE])).n, 1);
});

test("banners: only enabled, in-window banners are public; customers cannot manage; every change audited", async () => {
  await db.exec(`insert into public.promo_banners(heading, is_enabled, starts_at, ends_at, sort_order) values
    ('Live', true, '2026-11-01', '2026-12-31', 1), ('Disabled', false, null, null, 2), ('Expired', true, '2026-10-01', '2026-11-01', 3), ('Future', true, '2027-01-01', null, 4);`);
  const anonSees = await as(null, async () => (await db.query(`select heading from public.promo_banners order by sort_order`)).rows.map((r) => r.heading), { role: "anon", now: NOW });
  assert.deepEqual(anonSees, ["Live"]);
  await rejects(asUser(U.cust, `insert into public.promo_banners(heading, is_enabled) values ('Hack', true)`), /row-level security/);
  await asUser(U.admin, `insert into public.promo_banners(heading) values ('Admin banner')`);
  const audit = await one(`select action from public.audit_logs where action='insert_promo_banners' and actor_id=$1`, [U.admin]);
  assert.equal(audit.action, "insert_promo_banners");
  await rejects(asUser(U.admin, `insert into public.promo_banners(heading, image_path) values ('Bad path', '../secret.jpg')`), /check constraint/);
});

test("support tickets and favourites: customers see and create only their own", async () => {
  await asUser(U.cust, `insert into public.support_tickets(category, message) values ('freshness','Tomatoes were soft')`);
  await rejects(asUser(U.cust, `insert into public.support_tickets(category, message, status) values ('other','Close it myself','resolved')`), /row-level security/);
  const otherOrder = await one(`select id from public.orders where user_id<>$1 limit 1`, [U.cust]);
  if (otherOrder) await rejects(asUser(U.cust, `insert into public.support_tickets(category, message, order_id) values ('delivery','Not mine', $1)`, [otherOrder.id]), /row-level security/);
  assert.equal((await asUser(U.other, `select * from public.support_tickets`)).rows.length, 0);
  assert.ok((await asUser(U.admin, `select * from public.support_tickets`)).rows.length >= 1);
  await asUser(U.cust, `insert into public.favourites(product_id) values ($1)`, [P.tomato]);
  assert.equal((await asUser(U.other, `select * from public.favourites`)).rows.length, 0);
  await rejects(asUser(U.other, `insert into public.favourites(user_id, product_id) values ($1,$2)`, [U.cust, P.banana]), /row-level security/);
});

test("deals: disabled deals do nothing; enabled deal sells capped units at the deal price, rest at normal price", async () => {
  await db.query(`insert into public.promo_deals(id, variant_id, deal_price_paise, starts_at, ends_at, is_enabled, max_units_per_order, max_orders_per_customer)
                  values ($1,$2,100,'2026-11-01','2026-12-31',false,1,1)`, [id(700), V.t250]);
  let r = await place(U.cust, ADDR, { [V.t250]: 3 });
  assert.equal(r.total_paise, 3000, "disabled deal ignored");
  await db.query(`update public.promo_deals set is_enabled=true where id=$1`, [id(700)]);
  r = await place(U.cust, ADDR, { [V.t250]: 3 });
  assert.equal(r.discount_paise, 900);
  assert.equal(r.total_paise, 2100); // 1 x Rs1 + 2 x Rs10
  const lines = await itemsOfOrder(r.order_id);
  assert.deepEqual(lines.map((l) => [l.q, l.p, l.t, l.promo_type]), [[1, 100, 100, "deal"], [2, 1000, 2000, null]]);
  const o = await one(`select subtotal_paise, discount_paise, total_paise from public.orders where id=$1`, [r.order_id]);
  assert.deepEqual(o, { subtotal_paise: 3000, discount_paise: 900, total_paise: 2100 });
  r = await place(U.cust, ADDR, { [V.t250]: 1 });
  assert.equal(r.total_paise, 1000, "per-customer limit: second order pays full price");
});

test("deals: cancelled orders stop counting; total-unit cap and new-customer eligibility hold", async () => {
  const first = await one(`select r.order_id from public.promo_redemptions r where r.promo_id=$1 and r.user_id=$2`, [id(700), U.cust]);
  await admin(first.order_id, "cancelled", "test");
  let r = await place(U.cust, ADDR, { [V.t250]: 1 });
  assert.equal(r.total_paise, 100, "allowance returns after cancellation");
  await db.query(`update public.promo_deals set max_total_units=1 where id=$1`, [id(700)]);
  r = await place(U.other, ADDR2, { [V.t250]: 1 });
  assert.equal(r.total_paise, 1000, "total cap reached: normal price");
  await db.query(`insert into public.promo_deals(variant_id, deal_price_paise, starts_at, ends_at, is_enabled, eligibility) values ($1,100,'2026-11-01','2026-12-31',true,'new_customers')`, [V.banana]);
  r = await place(U.cust, ADDR, { [V.banana]: 1 });
  assert.equal(r.total_paise, 6000, "existing customer not eligible");
  r = await place(NEWBIE, ADDR_NEW, { [V.banana]: 1 });
  assert.equal(r.total_paise, 100, "new customer eligible");
});

test("customers cannot change prices or promotions: v2 refuses a total the server did not compute; no client writes", async () => {
  await rejects(place(U.other, ADDR2, { [V.t1k]: 1 }, { v2: true, expected: 100 }), /Prices or offers changed.*Rs 40\.00/);
  const left = await one(`select count(*)::int n from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [U.other]);
  assert.equal(left.n, 1, "refused order rolls back completely; basket kept");
  const ok = await place(U.other, ADDR2, { [V.t1k]: 1 }, { v2: true, expected: 4000 });
  assert.equal(ok.total_paise, 4000);
  await rejects(asUser(U.cust, `insert into public.promo_deals(variant_id, deal_price_paise, starts_at, ends_at, is_enabled) values ($1,0,'2026-11-01','2026-12-31',true)`, [V.t1k]), /row-level security/);
  await rejects(mustAffect(asUser(U.cust, `update public.product_variants set price_paise=1 where id=$1 returning id`, [V.t1k])), /row-level security/);
  await rejects(asUser(U.cust, `insert into public.promo_redemptions(promo_type, promo_id, user_id, order_id, quantity) select 'deal', $1, $2, id, 1 from public.orders limit 1`, [id(700), U.cust]), /permission denied/);
  const p = await one(`select has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('anon',$1,'execute') a`, ["public.create_order_from_cart_v2(uuid,uuid,uuid,uuid,text,text,date,text,integer)"]);
  assert.deepEqual(p, { u: false, a: false });
});

test("free items: zero-price line when the rule matches; limits, unavailable free size and client tampering", async () => {
  await db.query(`insert into public.promo_free_items(id, name, free_variant_id, free_quantity, trigger_type, min_subtotal_paise, starts_at, ends_at, is_enabled, max_per_customer)
                  values ($1,'Free banana',$2,1,'min_subtotal',5000,'2026-11-01','2026-12-31',true,1)`, [id(710), V.banana]);
  let r = await place(U.other, ADDR2, { [V.t1k]: 1 });
  assert.equal(r.free_items.length, 0, "below minimum: no gift");
  r = await place(U.other, ADDR2, { [V.t1k]: 2 });
  assert.equal(r.total_paise, 8000, "free item is never charged");
  assert.equal(r.free_items.length, 1);
  const free = (await itemsOfOrder(r.order_id)).find((l) => l.promo_type === "free_item");
  assert.deepEqual([free.variant_id, free.q, free.p, free.t], [V.banana, 1, 0, 0]);
  r = await place(U.other, ADDR2, { [V.t1k]: 2 });
  assert.equal(r.free_items.length, 0, "one per customer");
  await db.query(`update public.product_variants set is_available=false where id=$1`, [V.banana]);
  r = await place(U.cust, ADDR, { [V.t1k]: 2 });
  assert.equal(r.free_items.length, 0, "unavailable free size is not given");
  await db.query(`update public.product_variants set is_available=true where id=$1`, [V.banana]);
  await rejects(mustAffect(asUser(U.cust, `update public.promo_free_items set max_per_customer=99 where id=$1 returning id`, [id(710)])), /row-level security/);
  await db.query(`update public.promo_free_items set is_enabled=false where id=$1`, [id(710)]);
  await db.query(`update public.promo_deals set is_enabled=false`);
});

// ---- memberships
const SUB = (sid, plan, user, start, end) => ({ payload: { subscription: { entity: { id: sid, plan_id: plan, notes: { user_id: user }, current_start: start, current_end: end } } } });
const applyEvent = (eventId, type, payload) =>
  one(`select public.apply_razorpay_subscription_event($1,$2,$3::jsonb) r`, [eventId, type, JSON.stringify(payload)]).then((x) => x.r);
const epoch = (s) => Math.floor(Date.parse(s) / 1000);

test("membership: only a webhook activates it; duplicate webhooks never duplicate memberships", async () => {
  await db.query(`update public.membership_plans set razorpay_plan_id='plan_test_weekly', free_deliveries=2 where code='weekly'`);
  const payload = SUB("sub_test_1", "plan_test_weekly", U.cust, epoch("2026-11-15T00:00:00Z"), epoch("2026-11-22T00:00:00Z"));
  const r1 = await applyEvent("evt_1", "subscription.activated", payload);
  assert.equal(r1.status, "active");
  const r2 = await applyEvent("evt_1", "subscription.activated", payload);
  assert.deepEqual(r2, { duplicate: true });
  assert.equal((await one(`select count(*)::int n from public.memberships where user_id=$1`, [U.cust])).n, 1);
  assert.equal((await one(`select count(*)::int n from public.payment_webhook_events where event_id='evt_1'`)).n, 1);
  await rejects(applyEvent("evt_2", "subscription.activated", SUB("sub_x", "plan_unknown", U.cust, null, null)), /unknown membership plan/);
  await rejects(asUser(U.other, `insert into public.memberships(user_id, plan_code, status, current_period_start, current_period_end) values ($1,'weekly','active',now(),now()+interval '7 days')`, [U.other]), /permission denied/);
  const p = await one(`select has_function_privilege('authenticated','public.apply_razorpay_subscription_event(text,text,jsonb)','execute') u`);
  assert.equal(p.u, false);
  const mine = await as(U.cust, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now: NOW });
  assert.deepEqual([mine.status, mine.plan, mine.free_deliveries, mine.remaining], ["active", "weekly", 2, 2]);
});

test("membership: free delivery consumed once per order, never beyond the allowance; cancellation restores it once", async () => {
  const a = await place(U.cust, ADDR, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(a.delivery_fee_waived, true);
  assert.equal(a.total_paise, 4000);
  const b = await place(U.cust, ADDR, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(b.delivery_fee_waived, true);
  const c = await place(U.cust, ADDR, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(c.delivery_fee_waived, false, "allowance of 2 used up");
  assert.equal(c.total_paise, 7000);
  await rejects(db.query(`insert into public.membership_ledger(membership_id, order_id, entry, period_start) select membership_id, order_id, 'consume', period_start from public.membership_ledger where order_id=$1`, [a.order_id]), /duplicate key/);
  await admin(a.order_id, "cancelled", "customer request");
  await db.query(`update public.orders set status='refunded' where id=$1`, [a.order_id]);
  const restores = await one(`select count(*)::int n from public.membership_ledger where order_id=$1 and entry='restore'`, [a.order_id]);
  assert.equal(restores.n, 1, "restored exactly once");
  const mine = await as(U.cust, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now: NOW });
  assert.equal(mine.remaining, 1);
  const d = await place(U.other, ADDR2, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(d.delivery_fee_waived, false, "non-member pays the delivery fee");
  assert.equal(d.total_paise, 7000);
  await applyEvent("evt_3", "subscription.cancelled", SUB("sub_test_1", "plan_test_weekly", U.cust, null, null));
  const e = await place(U.cust, ADDR, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(e.delivery_fee_waived, false, "cancelled membership gives no benefit");
  assert.equal((await asUser(U.other, `select * from public.memberships`)).rows.length, 0, "members cannot see each other");
});

test("membership cancel state: only the server records it; the member's summary says it ends; other customers cannot see it", async () => {
  await applyEvent("evt_c1", "subscription.activated", SUB("sub_cancel_1", "plan_test_weekly", U.other, Date.parse("2026-11-17T00:00:00Z") / 1000, Date.parse("2026-11-24T00:00:00Z") / 1000));
  const before = await as(U.other, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now: NOW });
  assert.equal(before.cancel_at_period_end, false);
  await rejects(asUser(U.other, `update public.memberships set cancel_requested_at = now() where user_id = $1`, [U.other]), /permission denied/);
  await db.query(`update public.memberships set cancel_requested_at = now() where razorpay_subscription_id = 'sub_cancel_1'`); // what membership-ops does (service role)
  const after = await as(U.other, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now: NOW });
  assert.deepEqual([after.status, after.cancel_at_period_end], ["active", true], "still active until the period ends");
  assert.ok(after.cancel_requested_at);
  assert.equal((await asUser(U.cust, `select * from public.memberships where user_id = $1`, [U.other])).rows.length, 0, "another customer cannot see it");
  await applyEvent("evt_c2", "subscription.cancelled", SUB("sub_cancel_1", "plan_test_weekly", U.other, null, null));
  const ended = await as(U.other, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now: NOW });
  assert.equal(ended.status, "cancelled");
});

// ---- purchasing
test("purchasing: partial and full receiving update stock, prices and status; over-receiving and non-admins refused", async () => {
  const SUP = id(800), PO = id(801), ITEM = id(802);
  await db.exec(`insert into public.suppliers(id, name) values ('${SUP}','QA test supplier');
    insert into public.purchase_orders(id, supplier_id, po_number, status) values ('${PO}','${SUP}','PO-TEST-1','draft');
    insert into public.purchase_order_items(id, purchase_order_id, variant_id, quantity_ordered, unit_cost_paise) values ('${ITEM}','${PO}','${V.t1k}',10,2500);`);
  const receive = (actor, lines) => one(`select public.admin_receive_purchase_order($1,$2,$3::jsonb) r`, [actor, PO, JSON.stringify(lines)]).then((x) => x.r);
  await rejects(receive(U.admin, [{ item_id: ITEM, quantity: 1 }]), /Only placed purchase orders/);
  await db.query(`update public.purchase_orders set status='placed' where id=$1`, [PO]);
  await rejects(receive(U.packer, [{ item_id: ITEM, quantity: 1 }]), /Admin access required/);
  const before = Number((await one(`select coalesce((select quantity_on_hand from public.inventory where variant_id=$1),0) q`, [V.t1k])).q);
  assert.equal((await receive(U.admin, [{ item_id: ITEM, quantity: 4 }])).status, "partially_received");
  await rejects(receive(U.admin, [{ item_id: ITEM, quantity: 7 }]), /Cannot receive more than ordered/);
  assert.equal((await receive(U.admin, [{ item_id: ITEM, quantity: 6 }])).status, "received");
  const after = Number((await one(`select quantity_on_hand q from public.inventory where variant_id=$1`, [V.t1k])).q);
  assert.equal(after - before, 10);
  assert.equal((await one(`select count(*)::int n from public.inventory_transactions where reference_id=$1 and transaction_type='purchase'`, [PO])).n, 2);
  assert.equal((await one(`select last_price_paise p from public.supplier_products where supplier_id=$1 and variant_id=$2`, [SUP, V.t1k])).p, 2500);
  assert.ok((await one(`select count(*)::int n from public.supplier_price_history where supplier_id=$1 and source='purchase_receipt'`, [SUP])).n >= 1);
  for (const tbl of ["suppliers", "supplier_products", "purchase_orders", "supplier_price_history"])
    assert.equal((await asUser(U.cust, `select * from public.${tbl}`)).rows.length, 0, `customer cannot read ${tbl}`);
});

// ---- audit guarantee (required test 10)
test("a failed audit write blocks the change itself (role grant and admin config are never silently unaudited)", async () => {
  await db.exec(`alter table public.audit_logs add constraint test_block_role_audit check (action <> 'staff_role_granted') not valid;`);
  try {
    await rejects(grant(U.admin, NEWBIE, "packer_staff"), /test_block_role_audit/);
    assert.deepEqual(await rolesOf(NEWBIE), [], "role was not granted when its audit row failed");
  } finally {
    await db.exec(`alter table public.audit_logs drop constraint test_block_role_audit;`);
  }
  await db.exec(`alter table public.audit_logs add constraint test_block_banner_audit check (action <> 'insert_promo_banners') not valid;`);
  try {
    await rejects(asUser(U.admin, `insert into public.promo_banners(heading) values ('Unaudited?')`), /test_block_banner_audit/);
    assert.equal((await one(`select count(*)::int n from public.promo_banners where heading='Unaudited?'`)).n, 0);
  } finally {
    await db.exec(`alter table public.audit_logs drop constraint test_block_banner_audit;`);
  }
});

// ---- guest-basket merge (launch fix 21 Nov): applied once per merge id; corrupted rows never touched
test("guest merge: applied once per merge id, even when repeated (multiple tabs / repeated sign-in)", async () => {
  const MERGER = "f0000000-0000-4000-8000-000000000021";
  await db.exec(`insert into auth.users(id) values ('${MERGER}'); insert into public.profiles(id, full_name) values ('${MERGER}','Merge Tester');`);
  const merge = (mid, items, uid = MERGER) =>
    as(uid, async () => (await one(`select public.merge_guest_cart($1, $2::jsonb) r`, [mid, JSON.stringify(items)])).r, { role: "authenticated", now: NOW });
  const rows = async () => Object.fromEntries((await db.query(
    `select ci.variant_id, ci.quantity::text q from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [MERGER])).rows.map((r) => [r.variant_id, Number(r.q)]));
  const first = await merge("guest-aaaaaaaa", [{ variant_id: V.t1k, quantity: 2 }, { variant_id: V.t250, quantity: 1 }]);
  assert.equal(first.merged, true);
  assert.equal(first.applied, 2);
  for (let i = 0; i < 3; i++) assert.deepEqual(await merge("guest-aaaaaaaa", [{ variant_id: V.t1k, quantity: 2 }]).then((r) => [r.merged, r.duplicate]), [false, true]);
  assert.deepEqual(await rows(), { [V.t1k]: 2, [V.t250]: 1 }, "repeated merges of the same guest basket change nothing");
  const second = await merge("guest-bbbbbbbb", [{ variant_id: V.t1k, quantity: 49 }]);
  assert.deepEqual(second.capped, [{ variant_id: V.t1k, requested: 51 }], "a genuine sum above 50 is capped and reported, not hidden");
  assert.equal((await rows())[V.t1k], 50);
});

test("guest merge: invalid guest quantities are skipped and reported; a corrupted account line is never modified", async () => {
  const MERGER = "f0000000-0000-4000-8000-000000000022";
  await db.exec(`insert into auth.users(id) values ('${MERGER}'); insert into public.profiles(id, full_name) values ('${MERGER}','Merge Tester 2');
    insert into public.carts(user_id) values ('${MERGER}');`);
  const cart = await one(`select id from public.carts where user_id=$1`, [MERGER]);
  // A legacy corrupted line written before the quantity limit existed (the constraint is NOT VALID for old rows).
  // Recreate history: the row predates the limit, which production has as NOT VALID (old rows untouched).
  await db.exec(`alter table public.cart_items drop constraint cart_items_quantity_max;`);
  await db.query(`insert into public.cart_items(cart_id, variant_id, quantity) values ($1,$2,303872)`, [cart.id, V.t250]);
  await db.exec(`alter table public.cart_items add constraint cart_items_quantity_max check (quantity <= 50) not valid;`);
  const r = await as(MERGER, async () => (await one(`select public.merge_guest_cart($1, $2::jsonb) r`, ["guest-cccccccc", JSON.stringify([
    { variant_id: V.t250, quantity: 1 }, { variant_id: V.t1k, quantity: 9999 }, { variant_id: V.t1k, quantity: 1.5 },
    { variant_id: V.t1k, quantity: -4 }, { variant_id: "not-a-uuid", quantity: 1 }, { variant_id: V.banana, quantity: 3 },
  ])])).r, { role: "authenticated", now: NOW });
  assert.equal(r.applied, 1, "only the valid banana line is added");
  assert.deepEqual(r.skipped.map((s) => s.reason), ["existing_line_needs_attention", "invalid_quantity", "invalid_quantity", "invalid_quantity", "invalid"]);
  const legacy = await one(`select quantity::text q from public.cart_items where cart_id=$1 and variant_id=$2`, [cart.id, V.t250]);
  assert.equal(Number(legacy.q), 303872, "the corrupted line is left exactly as it was (no silent conversion to 50)");
});

test("guest merge: signed-in users only; nobody reads or writes merge bookkeeping directly", async () => {
  await rejects(as(null, () => db.query(`select public.merge_guest_cart('guest-dddddddd','[]'::jsonb)`), { role: "anon" }), /permission denied/);
  await rejects(as(U.cust, () => db.query(`select * from public.cart_merges`), { role: "authenticated" }), /permission denied/);
  await rejects(as(U.cust, () => db.query(`insert into public.cart_merges(cart_id, merge_id) select id, 'guest-eeeeeeee' from public.carts limit 1`), { role: "authenticated" }), /permission denied/);
  await rejects(as(U.cust, () => db.query(`select public.merge_guest_cart('short','[]'::jsonb)`), { role: "authenticated" }), /Invalid basket merge id/);
  const p = await one(`select has_function_privilege('anon','public.merge_guest_cart(text,jsonb)','execute') a, has_function_privilege('authenticated','public.merge_guest_cart(text,jsonb)','execute') u`);
  assert.deepEqual(p, { a: false, u: true });
});


// ---- online payments for orders (launch build 21 Nov): server-verified, idempotent, never browser-trusted
const placeOnline = async (user, addr, lines) => {
  await cartOf(user, lines);
  return as(null, async () => (await one(`select public.create_order_from_cart_v2($1,$2,$3,null,'razorpay',null,'2026-12-03'::date,'advance',null) r`, [user, addr, ZONE])).r, { now: NOW });
};
const pay = (args) => as(null, async () => (await one(
  `select public.apply_order_payment($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) r`,
  [args.source ?? "webhook", args.event ?? null, args.type ?? "payment.captured", args.rzpOrder, args.rzpPay ?? null, args.amount ?? null, args.outcome, args.refunded ?? null, JSON.stringify(args.payload ?? {})])).r);
const attach = (user, oid, rzp, amount) => as(null, async () => (await one(`select public.attach_razorpay_order($1,$2,$3,$4) r`, [user, oid, rzp, amount])).r);
const orderPay = async (oid) => one(`select o.status, o.payment_status, p.status pay_status, p.provider_payment_id from public.orders o join public.payments p on p.order_id=o.id and p.provider='razorpay' and p.provider_order_id is not null where o.id=$1`, [oid]);

test("online payment: order waits for payment; only the owner's matching amount attaches a Razorpay order", async () => {
  const o = await placeOnline(U.cust, ADDR, { [V.t1k]: 1 });
  const row = await one(`select status, payment_status, payment_method from public.orders where id=$1`, [o.order_id]);
  assert.deepEqual(row, { status: "pending", payment_status: "pending", payment_method: "razorpay" });
  await rejects(attach(U.other, o.order_id, "order_TESTabc123", o.total_paise), /Order not found/);
  await rejects(attach(U.cust, o.order_id, "order_TESTabc123", o.total_paise + 1), /does not match/);
  await rejects(attach(U.cust, o.order_id, "not-an-order", o.total_paise), /Invalid Razorpay order id/);
  const a = await attach(U.cust, o.order_id, "order_TESTabc123", o.total_paise);
  assert.equal(a.razorpay_order_id, "order_TESTabc123");
  const again = await attach(U.cust, o.order_id, "order_TESTother1", o.total_paise);
  assert.deepEqual(again, { razorpay_order_id: "order_TESTabc123", reused: true }, "never a second Razorpay order for one order");
  await rejects(admin(o.order_id, "confirmed"), /waiting for its online payment/);
});

test("online payment: wrong amount never marks paid; verified capture does; duplicates and late failures change nothing", async () => {
  const o = await placeOnline(U.cust, ADDR, { [V.t250]: 2 });
  await attach(U.cust, o.order_id, "order_TESTpay0001", o.total_paise);
  assert.equal((await pay({ rzpOrder: "order_TESTpay0001", rzpPay: "pay_A1", amount: o.total_paise - 1, outcome: "captured", event: "evt_pay_0" })).result, "amount_mismatch");
  assert.equal((await orderPay(o.order_id)).payment_status, "pending");
  const ok = await pay({ source: "verify", rzpOrder: "order_TESTpay0001", rzpPay: "pay_A1", amount: o.total_paise, outcome: "captured" });
  assert.equal(ok.result, "paid");
  assert.deepEqual(await pay({ rzpOrder: "order_TESTpay0001", rzpPay: "pay_A1", amount: o.total_paise, outcome: "captured", event: "evt_pay_1" }).then((r) => r.result), "already_paid", "webhook after verify is a no-op");
  assert.deepEqual(await pay({ rzpOrder: "order_TESTpay0001", rzpPay: "pay_A1", amount: o.total_paise, outcome: "captured", event: "evt_pay_1" }), { duplicate: true }, "repeated webhook event");
  assert.equal((await pay({ rzpOrder: "order_TESTpay0001", rzpPay: "pay_A0", outcome: "failed", event: "evt_pay_2", type: "payment.failed" })).result, "ignored_paid", "an earlier failed attempt never undoes a payment");
  assert.deepEqual(await orderPay(o.order_id), { status: "pending", payment_status: "paid", pay_status: "captured", provider_payment_id: "pay_A1" });
  const dup = await pay({ rzpOrder: "order_TESTpay0001", rzpPay: "pay_A2", amount: o.total_paise, outcome: "captured", event: "evt_pay_3" });
  assert.equal(dup.result, "duplicate_payment_refund_required");
  assert.equal((await one(`select count(*)::int n from public.payments where order_id=$1 and provider_payment_id='pay_A2'`, [o.order_id])).n, 1, "the second charge is recorded for a refund");
  assert.equal((await admin(o.order_id, "confirmed")).r.status, "confirmed", "a paid online order can be confirmed");
  const audits = await one(`select count(*)::int n from public.audit_logs where entity_id=$1 and action like 'order_payment_%'`, [o.order_id]);
  assert.ok(audits.n >= 4);
});

test("online payment: refunds (partial, full) and cancelling a paid order flags a refund", async () => {
  const o = await placeOnline(U.cust, ADDR, { [V.t1k]: 1 });
  await attach(U.cust, o.order_id, "order_TESTrefund01", o.total_paise);
  await pay({ source: "verify", rzpOrder: "order_TESTrefund01", rzpPay: "pay_R1", amount: o.total_paise, outcome: "captured" });
  const c = await admin(o.order_id, "cancelled", "customer asked");
  assert.equal(c.r.refund_required, true);
  assert.equal((await pay({ rzpOrder: "order_TESTrefund01", outcome: "refunded", refunded: 1000, event: "evt_ref_1", type: "refund.processed" })).result, "partially_refunded");
  assert.equal((await pay({ rzpOrder: "order_TESTrefund01", outcome: "refunded", refunded: o.total_paise, event: "evt_ref_2", type: "refund.processed" })).result, "refunded");
  assert.deepEqual(await orderPay(o.order_id), { status: "cancelled", payment_status: "refunded", pay_status: "refunded", provider_payment_id: "pay_R1" });
  assert.deepEqual(await pay({ rzpOrder: "order_UNKNOWN0001", rzpPay: "pay_X", amount: 100, outcome: "captured", event: "evt_sub_1" }), { ignored: true }, "membership invoices and unknown orders are ignored");
});

test("online payment: an unpaid order expires, is cancelled and its items return to the basket; a paid one never expires", async () => {
  const o = await placeOnline(U.other, ADDR2, { [V.t1k]: 2, [V.t250]: 1 });
  const basket = async () => Object.fromEntries((await db.query(`select ci.variant_id, ci.quantity::int q from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [U.other])).rows.map((r) => [r.variant_id, r.q]));
  assert.deepEqual(await basket(), {}, "checkout emptied the basket");
  const e = await as(null, async () => (await one(`select public.expire_unpaid_online_order($1,$2) r`, [o.order_id, "Online payment not completed"])).r);
  assert.equal(e.expired, true);
  assert.deepEqual(await basket(), { [V.t1k]: 2, [V.t250]: 1 }, "nothing the customer chose is lost");
  assert.equal(await status(o.order_id), "cancelled");
  await db.query(`delete from public.cart_items where cart_id=(select id from public.carts where user_id=$1)`, [U.other]);
  const p = await placeOnline(U.other, ADDR2, { [V.t1k]: 1 });
  await attach(U.other, p.order_id, "order_TESTexpire1", p.total_paise);
  await pay({ source: "verify", rzpOrder: "order_TESTexpire1", rzpPay: "pay_E1", amount: p.total_paise, outcome: "captured" });
  const no = await as(null, async () => (await one(`select public.expire_unpaid_online_order($1,$2) r`, [p.order_id, "x"])).r);
  assert.equal(no.expired, false);
});

test("online payment functions are server-only", async () => {
  for (const sig of ["public.attach_razorpay_order(uuid,uuid,text,integer)", "public.apply_order_payment(text,text,text,text,text,integer,text,integer,jsonb)", "public.expire_unpaid_online_order(uuid,text)"]) {
    const p = await one(`select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`, [sig]);
    assert.deepEqual(p, { a: false, u: false, s: true }, sig);
  }
});


// ---- coupons (launch build 21 Nov): server-side only, limits under lock, one per order, never negative
const COUPONER = "f0000000-0000-4000-8000-000000000031", ADDR_C = id(431);
const couponOrder = async (code, lines, { expected = null, user = COUPONER, addr = ADDR_C } = {}) => {
  await cartOf(user, lines);
  return as(null, async () => (await one(`select public.create_order_from_cart_v3($1,$2,$3,null,'cod',null,'2026-12-03'::date,'advance',$4,$5) r`, [user, addr, ZONE, expected, code])).r, { now: NOW });
};
const checkCoupon = (code, user = COUPONER) => as(user, async () => (await one(`select public.check_coupon($1) r`, [code])).r, { role: "authenticated", now: NOW });
const mkCoupon = (cols) => {
  const keys = Object.keys(cols);
  return db.query(`insert into public.coupons(${keys.join(",")}) values (${keys.map((_, i) => "$" + (i + 1)).join(",")})`, Object.values(cols));
};

test("coupons: setup a fresh customer; new coupons start disabled; codes are validated", async () => {
  await db.exec(`insert into auth.users(id) values ('${COUPONER}'); insert into public.profiles(id, full_name) values ('${COUPONER}','Coupon Tester');
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${ADDR_C}','${COUPONER}','C','9000000031','31 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056);`);
  await mkCoupon({ code: "WELCOME10", discount_type: "percentage", discount_value: 10 });
  assert.equal((await one(`select is_active from public.coupons where code='WELCOME10'`)).is_active, false);
  await cartOf(COUPONER, { [V.t1k]: 2 });
  assert.deepEqual(await checkCoupon("welcome10").then((r) => [r.valid, r.message]), [false, "This coupon is not active."]);
  assert.deepEqual(await checkCoupon("NOPE1").then((r) => [r.valid, r.message]), [false, "This coupon code is not valid."]);
  await rejects(mkCoupon({ code: "bad code", discount_type: "flat", discount_value: 100 }), /coupons_code_format/);
  await rejects(mkCoupon({ code: "TOOMUCH", discount_type: "percentage", discount_value: 150 }), /coupons_percentage_range/);
  await rejects(as(null, () => db.query(`select public.check_coupon('WELCOME10')`), { role: "anon" }), /permission denied/);
  assert.equal((await as(COUPONER, () => db.query(`select * from public.coupons`), { role: "authenticated" })).rows.length, 0, "customers cannot list coupon codes");
});

test("coupons: percentage with a cap; order total, payment and redemption recorded; preview matches the order", async () => {
  await db.query(`update public.coupons set is_active=true, max_discount_paise=500 where code='WELCOME10'`);
  await cartOf(COUPONER, { [V.t1k]: 2 }); // 2 x Rs 40 = Rs 80 -> 10% = Rs 8, capped at Rs 5
  const pre = await checkCoupon("WELCOME10");
  assert.deepEqual([pre.valid, pre.discount_paise], [true, 500]);
  const o = await couponOrder("WELCOME10", { [V.t1k]: 2 }, { expected: 8000 - 500 });
  assert.equal(o.total_paise, 7500);
  assert.equal(o.coupon_discount_paise, 500);
  const row = await one(`select subtotal_paise, discount_paise, total_paise, coupon_code from public.orders where id=$1`, [o.order_id]);
  assert.deepEqual(row, { subtotal_paise: 8000, discount_paise: 500, total_paise: 7500, coupon_code: "WELCOME10" });
  assert.equal((await one(`select amount_paise from public.payments where order_id=$1`, [o.order_id])).amount_paise, 7500);
  assert.equal((await one(`select discount_paise from public.coupon_redemptions where order_id=$1`, [o.order_id])).discount_paise, 500);
  await rejects(db.query(`insert into public.coupon_redemptions(coupon_id,user_id,order_id,discount_paise) select coupon_id,user_id,order_id,1 from public.coupon_redemptions where order_id=$1`, [o.order_id]), /duplicate key/, "one coupon per order");
});

test("coupons: per-customer and total limits hold; a cancelled order gives the use back", async () => {
  await mkCoupon({ code: "ONCE", discount_type: "flat", discount_value: 1000, per_user_limit: 1, usage_limit: 2, is_active: true });
  const a = await couponOrder("ONCE", { [V.t1k]: 1 });
  assert.equal(a.total_paise, 3000);
  assert.equal((await checkCoupon("ONCE")).message, "You have already used this coupon.");
  await rejects(couponOrder("ONCE", { [V.t1k]: 1 }), /Coupon ONCE: You have already used this coupon/);
  const basket = await one(`select count(*)::int n from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [COUPONER]);
  assert.equal(basket.n, 1, "a refused coupon refuses the whole order and keeps the basket");
  await admin(a.order_id, "cancelled", "test");
  const again = await couponOrder("ONCE", { [V.t1k]: 1 });
  assert.equal(again.coupon_discount_paise, 1000, "cancellation returned the use");
  const b = await couponOrder("ONCE", { [V.t1k]: 1 }, { user: U.other, addr: ADDR2 });
  assert.equal(b.coupon_discount_paise, 1000);
  await rejects(couponOrder("ONCE", { [V.t1k]: 1 }, { user: U.cust, addr: ADDR }), /fully used/);
});

test("coupons: minimum order, expiry, start date, first order only, eligible category and never below zero", async () => {
  await mkCoupon({ code: "MIN100", discount_type: "flat", discount_value: 500, min_order_paise: 10000, is_active: true });
  assert.match((await checkCoupon("MIN100")).message, /Add items worth Rs/);
  await mkCoupon({ code: "OLD", discount_type: "flat", discount_value: 500, expires_at: "2026-11-01", is_active: true });
  assert.equal((await checkCoupon("OLD")).message, "This coupon has expired.");
  await mkCoupon({ code: "LATER", discount_type: "flat", discount_value: 500, starts_at: "2026-12-25", is_active: true });
  assert.equal((await checkCoupon("LATER")).message, "This coupon is not active yet.");
  await mkCoupon({ code: "FIRST", discount_type: "flat", discount_value: 500, first_order_only: true, is_active: true });
  assert.equal((await checkCoupon("FIRST")).message, "This coupon is for your first order only.");
  await db.exec(`insert into public.categories(id, name, slug) values ('${id(77)}','Fruit only','fruit-only')`);
  await mkCoupon({ code: "FRUIT", discount_type: "percentage", discount_value: 50, eligible_category_ids: `{${id(77)}}`, is_active: true });
  assert.equal((await checkCoupon("FRUIT")).message, "This coupon does not apply to the items in your basket.");
  await mkCoupon({ code: "HUGE", discount_type: "flat", discount_value: 999900, is_active: true });
  const h = await couponOrder("HUGE", { [V.t250]: 1 });
  assert.equal(h.total_paise, 0, "the discount is capped at the goods value; never negative");
  assert.equal(h.coupon_discount_paise, 1000);
});

test("coupons: not combinable with ₹1 deals unless allowed; a changed total refuses the order", async () => {
  const DEAL = id(780);
  await db.query(`insert into public.promo_deals(id, variant_id, deal_price_paise, starts_at, ends_at, is_enabled, max_units_per_order, max_orders_per_customer)
                  values ($1,$2,100,'2026-11-01','2026-12-31',true,1,5)`, [DEAL, V.t250]);
  await mkCoupon({ code: "NOSTACK", discount_type: "flat", discount_value: 200, is_active: true });
  await rejects(couponOrder("NOSTACK", { [V.t250]: 2, [V.t1k]: 1 }, { user: U.other, addr: ADDR2 }), /cannot be combined with today's offers/);
  await db.query(`update public.coupons set allow_with_offers=true where code='NOSTACK'`);
  const ok = await couponOrder("NOSTACK", { [V.t250]: 2, [V.t1k]: 1 }, { user: U.other, addr: ADDR2 });
  // regular Rs 60 (2x10 + 40); deal saves Rs 9 -> Rs 51; coupon Rs 2 on regular-price lines -> Rs 49
  assert.equal(ok.total_paise, 4900);
  await rejects(couponOrder("NOSTACK", { [V.t1k]: 1 }, { user: U.other, addr: ADDR2, expected: 4000 }), /Prices or offers changed.*Rs 38\.00/);
  await db.query(`update public.promo_deals set is_enabled=false where id=$1`, [DEAL]);
});

test("coupon functions: preview for signed-in users only; checkout and rules server-only", async () => {
  const p = await one(`select has_function_privilege('authenticated','public.create_order_from_cart_v3(uuid,uuid,uuid,uuid,text,text,date,text,integer,text)','execute') v3u,
    has_function_privilege('anon','public.check_coupon(text)','execute') ca, has_function_privilege('authenticated','public.check_coupon(text)','execute') cu`);
  assert.deepEqual(p, { v3u: false, ca: false, cu: true });
  const audit = await one(`select count(*)::int n from public.audit_logs where entity_type='coupons'`);
  assert.ok(audit.n >= 1, "coupon changes are audited");
});


// ---- memberships: renewal, failed payment (halted), resume, cancellation (launch build 21 Nov)
test("membership: a renewal starts a fresh allowance; a failed renewal stops the benefit until it is paid again", async () => {
  const MEMBER = "f0000000-0000-4000-8000-000000000041", ADDR_M = id(441);
  await db.exec(`insert into auth.users(id) values ('${MEMBER}'); insert into public.profiles(id, full_name) values ('${MEMBER}','Member');
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${ADDR_M}','${MEMBER}','M','9000000041','41 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056);`);
  await db.query(`update public.membership_plans set razorpay_plan_id='plan_test_monthly', free_deliveries=1 where code='monthly'`);
  const sub = (start, end) => SUB("sub_renew_1", "plan_test_monthly", MEMBER, epoch(start), epoch(end));
  await applyEvent("evt_rn1", "subscription.activated", sub("2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z"));
  const mine = async (now) => as(MEMBER, async () => (await one(`select public.my_membership() m`)).m, { role: "authenticated", now });
  const a = await place(MEMBER, ADDR_M, { [V.t1k]: 1 }, { zone: ZONE_FEE });
  assert.equal(a.delivery_fee_waived, true);
  assert.equal((await mine(NOW)).remaining, 0, "allowance used in the first period");
  await applyEvent("evt_rn2", "subscription.charged", sub("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
  const DEC = "2026-12-02 10:00+05:30";
  const renewed = await mine(DEC);
  assert.deepEqual([renewed.status, renewed.remaining, renewed.period_start.slice(0, 10)], ["active", 1, "2026-12-01"], "renewal gives a fresh allowance");
  const b = await place(MEMBER, ADDR_M, { [V.t1k]: 1 }, { zone: ZONE_FEE, date: "2026-12-05", now: DEC });
  assert.equal(b.delivery_fee_waived, true);
  await applyEvent("evt_rn3", "subscription.halted", sub("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
  assert.equal((await mine(DEC)).status, "halted");
  await db.query(`delete from public.membership_ledger where order_id=$1`, [b.order_id]); // free the allowance to prove "halted" blocks it
  const c = await place(MEMBER, ADDR_M, { [V.t1k]: 1 }, { zone: ZONE_FEE, date: "2026-12-06", now: DEC });
  assert.equal(c.delivery_fee_waived, false, "a halted (failed payment) membership gives no free delivery");
  await applyEvent("evt_rn4", "subscription.resumed", sub("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
  assert.equal((await mine(DEC)).status, "active");
  await applyEvent("evt_rn5", "subscription.cancelled", sub("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
  assert.equal((await mine(DEC)).status, "cancelled");
  const events = await one(`select count(*)::int n from public.payment_webhook_events where event_id like 'evt_rn%'`);
  assert.equal(events.n, 5);
  const audits = await one(`select count(*)::int n from public.audit_logs where action like 'membership_%' and metadata->>'event_id' like 'evt_rn%'`);
  assert.equal(audits.n, 5, "every membership change is audited");
});


// ---- rollback scripts never delete data (runs last; everything happens inside a transaction that is rolled back)
test("rollback scripts refuse while their tables hold data, and run cleanly once empty", async () => {
  const rb = (f) => readFileSync(path.join(here, "..", "rollback", f), "utf8");
  const files = [
    "20261120140000_supplier_purchasing_rollback.sql",
    "20261120130000_promotions_checkout_rollback.sql",
    "20261120120000_memberships_rollback.sql",
    "20261120110000_banners_support_favourites_rollback.sql",
    "20261120100000_variant_availability_rollback.sql",
  ];
  for (const f of files) {
    await db.exec("begin");
    try {
      await rejects(db.exec(rb(f)), /Rollback refused/);
    } finally {
      await db.exec("rollback");
    }
  }
  const before = await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`);
  await db.exec("begin");
  try {
    await db.exec(`delete from public.supplier_price_history; delete from public.supplier_products;
      delete from public.promo_redemptions; update public.order_items set promo_type = null, promo_id = null where promo_type is not null;
      delete from public.promo_deals; delete from public.promo_free_items;
      delete from public.membership_ledger; delete from public.memberships; delete from public.payment_webhook_events;
      delete from public.favourites; delete from public.support_tickets; delete from public.promo_banners;
      update public.product_variants set is_available = true where not is_available; delete from public.variant_availability_log;`);
    for (const f of files) await db.exec(rb(f));
    assert.equal((await one(`select to_regclass('public.promo_deals') t`)).t, null);
    assert.equal((await one(`select to_regclass('public.memberships') t`)).t, null);
    assert.equal((await one(`select count(*)::int n from information_schema.columns where table_name = 'product_variants' and column_name = 'is_available'`)).n, 0);
    const after = await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`);
    assert.deepEqual(after, before, "orders and order lines are never touched by a rollback");
    assert.ok((await one(`select count(*)::int n from pg_proc where proname = 'create_order_from_cart' and pronargs = 6`)).n === 1);
  } finally {
    await db.exec("rollback");
  }
  assert.ok((await one(`select to_regclass('public.promo_deals') t`)).t, "test transaction rolled back");
});

// ---- optional free-item offers for all customers (21 Nov): admin-managed, customer-chosen, prepaid only, one per order
const asAuth = (uid, sql, params = []) => as(uid, async () => (await one(sql, params)).r, { role: "authenticated", now: NOW });
const placeV3 = async (user, addr, lines, method, { keepOffer = true } = {}) => {
  await cartOf(user, lines);
  return as(null, async () => (await one(`select public.create_order_from_cart_v3($1,$2,$3,null,$4,null,'2026-12-03'::date,'advance',null,null) r`, [user, addr, ZONE, method])).r, { now: NOW });
};
let OFFER, OFFER_OFF;

test("free offers: only admins manage them (new ones disabled); customers see only enabled offers; choosing is validated on the server", async () => {
  await rejects(asUser(U.cust, `insert into public.free_offers(title, variant_id) values ('Hack', $1)`, [V.banana]), /row-level security/);
  OFFER = (await asUser(U.admin, `insert into public.free_offers(title, variant_id, quantity) values ('Free banana', $1, 1) returning id, is_enabled`, [V.banana])).rows[0];
  assert.equal(OFFER.is_enabled, false, "new offers start disabled");
  OFFER_OFF = (await asUser(U.admin, `insert into public.free_offers(title, variant_id) values ('Disabled one', $1) returning id`, [V.t250])).rows[0];
  assert.equal((await asUser(U.cust, `select * from public.free_offers`)).rows.length, 0, "disabled offers are not visible");
  await mustAffect(asUser(U.admin, `update public.free_offers set is_enabled = true where id = $1 returning id`, [OFFER.id]));
  await rejects(asUser(U.cust, `update public.free_offers set quantity = 10 where id = $1`, [OFFER.id]).then(() => asUser(U.cust, `select quantity from public.free_offers where id=$1 and quantity = 10`, [OFFER.id])).then((r) => { if (!r.rows.length) throw new Error("not changed"); }), /not changed/);
  assert.deepEqual((await asUser(U.cust, `select id from public.free_offers`)).rows.map((r) => r.id), [OFFER.id]);
  assert.deepEqual((await asUser(U.other, `select id from public.free_offers`)).rows.map((r) => r.id), [OFFER.id], "every customer sees the same offers");
  await rejects(asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [OFFER_OFF.id]), /no longer available/);
  const chosen = await asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [OFFER.id]);
  assert.equal(chosen.free_offer_id, OFFER.id);
  assert.equal((await one(`select free_offer_id from public.carts where user_id=$1`, [U.other])) ?.free_offer_id ?? null, null, "another customer's basket is not affected");
  await rejects(as(null, () => db.query(`select public.set_cart_free_offer($1)`, [OFFER.id]), { role: "anon", now: NOW }), /permission denied|Sign in/);
  const audit = await one(`select count(*)::int n from public.audit_logs where entity_type='free_offers'`);
  assert.ok(audit.n >= 2, "admin changes are audited");
});

test("free offers: COD refused while one is chosen; online adds exactly one Rs 0 line; totals, coupons and prices unchanged; removing restores COD", async () => {
  await rejects(placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "cod"), /Cash on Delivery is not available with a free item/);
  assert.ok((await one(`select count(*)::int n from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1`, [U.cust])).n > 0, "basket kept after refusal");
  const plain = await placeV3(U.other, ADDR2, { [V.t1k]: 1 }, "razorpay");
  const o = await placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "razorpay");
  assert.equal(o.total_paise, plain.total_paise, "the free item never changes the payable total");
  const free = (await itemsOfOrder(o.order_id)).filter((i) => i.promo_type === "free_item");
  assert.deepEqual(free.map((i) => [i.variant_id, i.q, i.p, i.t]), [[V.banana, 1, 0, 0]], "exactly one free line at Rs 0");
  assert.equal((await one(`select free_offer_id from public.carts where user_id=$1`, [U.cust])).free_offer_id, null, "used once; the basket is clear again");
  const price = await one(`select price_paise from public.product_variants where id=$1`, [V.banana]);
  assert.ok(price.price_paise > 0, "catalogue price untouched");
  await rejects(admin(o.order_id, "confirmed"), /waiting for its online payment/, "unpaid (failed/abandoned) online order cannot be packed");
  // choose, disable the offer, then checkout: refused; remove the choice: COD works again
  await asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [OFFER.id]);
  await asUser(U.admin, `update public.free_offers set is_enabled = false where id = $1`, [OFFER.id]);
  await rejects(placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "razorpay"), /no longer available/);
  await asAuth(U.cust, `select public.set_cart_free_offer(null) r`);
  const cod = await placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "cod");
  assert.ok(!(await itemsOfOrder(cod.order_id)).some((i) => i.promo_type === "free_item"), "COD works again without a free item");
});

test("free offers: choosing then removing works repeatedly in one session (remove never touches the unset offer record)", async () => {
  await asUser(U.admin, `update public.free_offers set is_enabled = true where id = $1`, [OFFER.id]);
  for (let i = 0; i < 2; i++) {
    const add = await asAuth(U.other, `select public.set_cart_free_offer($1) r`, [OFFER.id]);
    assert.equal(add.free_offer_id, OFFER.id);
    const del = await asAuth(U.other, `select public.set_cart_free_offer(null) r`);
    assert.equal(del.free_offer_id, null);
  }
  assert.equal((await one(`select free_offer_id from public.carts where user_id=$1`, [U.other])).free_offer_id, null);
});

test("payment safety: unpaid online orders never reach the packer queue; paid online and COD orders do", async () => {
  const unpaid = await placeV3(U.other, ADDR2, { [V.t1k]: 1 }, "razorpay");
  const cod = await placeV3(U.other, ADDR2, { [V.t1k]: 1 }, "cod");
  const q = await as(U.packer, async () => (await one(`select public.packer_queue() r`)).r, { role: "authenticated", now: NOW });
  const ids = q.map((o) => o.id);
  assert.ok(!ids.includes(unpaid.order_id), "unpaid online order hidden from packers");
  assert.ok(ids.includes(cod.order_id), "COD order still visible");
  await attach(U.other, unpaid.order_id, "order_PQtest00001", unpaid.total_paise);
  await pay({ event: "evt_pq_1", rzpOrder: "order_PQtest00001", rzpPay: "pay_PQtest00001", amount: unpaid.total_paise, outcome: "captured" });
  const q2 = await as(U.packer, async () => (await one(`select public.packer_queue() r`)).r, { role: "authenticated", now: NOW });
  assert.ok(q2.map((o) => o.id).includes(unpaid.order_id), "visible once verified paid");
});

// ---- 28 Nov 2026: inventory and delivery controls, bargain switches, rider batches, offer windows ----------------------
const stockOf = async (v) => one(`select quantity_on_hand::int h, quantity_reserved::int r from public.inventory where variant_id=$1`, [v]);
const sameDay = async (user, addr, lines, now = "2026-12-02 09:00+05:30") => {
  await cartOf(user, lines);
  return as(null, async () => (await one(`select public.create_order_from_cart($1,$2,$3,null,'cod',null,'2026-12-02'::date,'same_day') r`, [user, addr, ZONE])).r, { now });
};

test("controls default to today's behaviour: nothing tracked, both delivery modes on, bargain on", async () => {
  const p = await one(`select instant_delivery_enabled i, next_day_delivery_enabled n, bargain_enabled b from public.products where id=$1`, [P.tomato]);
  assert.deepEqual(p, { i: true, n: true, b: true });
  assert.equal((await one(`select track_stock t from public.product_variants where id=$1`, [V.t1k])).t, false);
  const o = await place(U.cust, ADDR, { [V.t1k]: 3 });
  assert.ok(o.order_id, "untracked sizes are not limited by warehouse stock");
  await admin(o.order_id, "cancelled", "test");
});

test("tracked stock: reserved atomically at checkout, never oversold, released once on cancel, consumed on delivery", async () => {
  await db.exec(`insert into public.inventory(variant_id, quantity_on_hand, quantity_reserved) values ('${V.banana}', 5, 0)
    on conflict (variant_id) do update set quantity_on_hand = 5, quantity_reserved = 0;
    update public.product_variants set track_stock = true where id = '${V.banana}';`);
  const a = await place(U.cust, ADDR, { [V.banana]: 3 });
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 3 });
  await rejects(sameDay(U.other, ADDR2, { [V.banana]: 3 }), /Only 2 left of Banana/); // Instant refuses; Advance would book (1 Dec)
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 3 }, "a refused checkout reserves nothing");
  const b = await place(U.other, ADDR2, { [V.banana]: 2 });
  await rejects(sameDay(U.cust, ADDR, { [V.banana]: 1 }), /out of stock/);
  const pub = await as(null, async () => (await db.query(`select * from public.catalogue_stock() where variant_id=$1`, [V.banana])).rows[0], { role: "anon" });
  assert.equal(Number(pub.available), 0);
  // admin cancel (the function releases itself): the trigger closes the reservation without releasing twice
  await admin(a.order_id, "cancelled", "test");
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 2 });
  assert.equal((await one(`select status from public.inventory_reservations where order_id=$1`, [a.order_id])).status, "released");
  // any other cancel path: the trigger releases
  await db.query(`update public.orders set status='cancelled' where id=$1`, [b.order_id]);
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 0 });
  assert.equal((await one(`select count(*)::int n from public.inventory_transactions where reference_id=$1 and transaction_type='release'`, [b.order_id])).n, 1);
  // delivery consumes: on-hand and reserved both drop once
  const c = await place(U.cust, ADDR, { [V.banana]: 2 }, { date: "2026-12-04" });
  await admin(c.order_id, "confirmed"); await packer(c.order_id, "processing"); await packer(c.order_id, "packed");
  await assign(c.order_id);
  const aid = (await one(`select id from public.delivery_assignments where order_id=$1`, [c.order_id])).id;
  await rider(aid, "accepted"); await rider(aid, "picked_up"); await rider(aid, "delivered");
  assert.deepEqual(await stockOf(V.banana), { h: 3, r: 0 });
  assert.equal((await one(`select status from public.inventory_reservations where order_id=$1`, [c.order_id])).status, "consumed");
  await db.exec(`update public.product_variants set track_stock = false where id = '${V.banana}'`);
});

test("low stock: public catalogue flags low stock at the threshold; no quantity published for untracked sizes; reservations not public", async () => {
  await db.exec(`update public.product_variants set track_stock = true where id = '${V.banana}';
    update public.inventory set quantity_on_hand = 10, quantity_reserved = 0, low_stock_threshold = 10 where variant_id = '${V.banana}';`);
  const rows = await as(null, async () => (await db.query(`select variant_id, track_stock, available::int a, low_stock from public.catalogue_stock()`)).rows, { role: "anon" });
  const ban = rows.find((r) => r.variant_id === V.banana), tom = rows.find((r) => r.variant_id === V.t1k);
  assert.deepEqual([ban.a, ban.low_stock], [10, true]);
  assert.equal(tom.a, null, "untracked: no quantity published");
  const seen = await as(U.cust, async () => (await db.query(`select * from public.inventory_reservations`)).rows, { role: "authenticated" });
  assert.equal(seen.length, 0, "customers cannot read reservations");
  await db.exec(`update public.product_variants set track_stock = false where id = '${V.banana}'`);
});

test("delivery modes are independent: instant off still allows next-day, next-day off still allows instant", async () => {
  await db.exec(`update public.products set instant_delivery_enabled = false where id = '${P.tomato}'`);
  await rejects(sameDay(U.cust, ADDR, { [V.t1k]: 1 }), /not available for instant \(same-day\) delivery/);
  const nd = await place(U.cust, ADDR, { [V.t1k]: 1 }, { date: "2026-12-05" });
  assert.ok(nd.order_id, "next-day still works with instant off");
  assert.equal((await one(`select next_day_delivery_enabled n from public.products where id=$1`, [P.tomato])).n, true);
  await admin(nd.order_id, "cancelled", "test");
  await db.exec(`update public.products set instant_delivery_enabled = true, next_day_delivery_enabled = false where id = '${P.tomato}'`);
  await rejects(place(U.cust, ADDR, { [V.t1k]: 1 }, { date: "2026-12-06" }), /not available for next-day delivery/);
  const sd = await sameDay(U.cust, ADDR, { [V.t1k]: 1 });
  assert.ok(sd.order_id, "instant still works with next-day off");
  await admin(sd.order_id, "cancelled", "test");
  await db.exec(`update public.products set next_day_delivery_enabled = true where id = '${P.tomato}'`);
  const audit = await one(`select count(*)::int n from public.audit_logs where action='control_changed' and entity_id=$1`, [P.tomato]);
  assert.ok(audit.n >= 3, "switch changes are audited");
});

test("bargain switches: global off and product off refuse new requests on the server", async () => {
  const submit = () => as(U.cust, () => one(`select public.submit_bargain_request($1,10,30000,null) r`, [V.t1k]), { role: "authenticated", now: NOW });
  await db.exec(`update public.store_settings set value='{"value": false}' where key='bargain_enabled'`);
  await rejects(submit(), /Bargaining is paused/);
  await db.exec(`update public.store_settings set value='{"value": true}' where key='bargain_enabled'; update public.products set bargain_enabled=false where id='${P.tomato}'`);
  await rejects(submit(), /not available for this product/);
  await db.exec(`update public.products set bargain_enabled=true where id='${P.tomato}'`);
});

test("rider batch: packed orders only, no duplicates, limits 20 / self-pickup 10, all-or-nothing, server-only", async () => {
  const packed = [];
  for (let i = 0; i < 3; i++) {
    const o = await place(U.cust, ADDR, { [V.t1k]: 1 }, { date: `2026-12-1${i}` });
    await admin(o.order_id, "confirmed"); await packer(o.order_id, "processing"); await packer(o.order_id, "packed");
    packed.push(o.order_id);
  }
  const pending = (await place(U.cust, ADDR, { [V.t1k]: 1 }, { date: "2026-12-14" })).order_id;
  const batch = (ids, self = false, actor = U.admin, staff = STAFF) => as(null, () => one(`select public.admin_assign_delivery_batch($1,$2,$3::uuid[],$4) r`, [actor, staff, ids, self]));
  await rejects(batch([packed[0], pending]), /not packed/);
  assert.equal((await one(`select count(*)::int n from public.delivery_assignments where order_id=$1`, [packed[0]])).n, 0, "all-or-nothing");
  await rejects(batch([packed[0], packed[0]]), /selected twice/);
  await rejects(batch(Array.from({ length: 21 }, (_, i) => id(9000 + i))), /between 1 and 20/);
  await rejects(batch(Array.from({ length: 11 }, (_, i) => id(9000 + i)), true), /between 1 and 10/);
  await rejects(batch([packed[0]], false, U.cust), /Not authorized/);
  await rejects(batch([packed[0]], true), /your own delivery profile/);
  const r = (await batch(packed.slice(0, 2))).r;
  assert.equal(r.assigned, 2);
  await rejects(batch([packed[1]]), /already assigned/);
  assert.equal((await one(`select count(*)::int n from public.audit_logs where action='delivery_assigned' and metadata->>'batch_id'=$1`, [r.batch_id])).n, 2);
  const wl = await as(U.admin, async () => (await db.query(`select assigned from public.admin_rider_workload() where delivery_staff_id=$1`, [STAFF])).rows[0], { role: "authenticated" });
  assert.ok(wl.assigned >= 2);
  await rejects(as(U.cust, () => db.query(`select * from public.admin_rider_workload()`), { role: "authenticated" }), /Not authorized/);
  await rejects(as(U.admin, () => db.query(`select public.admin_assign_delivery_batch($1,$2,$3::uuid[],false)`, [U.admin, STAFF, [packed[2]]]), { role: "authenticated" }), /permission denied/);
  for (const o of [...packed, pending]) await admin(o, "cancelled", "test").catch(() => {});
});

test("free offers: dates limit when an offer can be chosen; COD only when the offer allows it", async () => {
  const fo = (await asUser(U.admin, `insert into public.free_offers(title, variant_id, quantity, is_enabled, starts_at, ends_at) values ('Window', $1, 1, true, '2026-11-01', '2026-11-10') returning id`, [V.banana])).rows[0];
  await rejects(asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [fo.id]), /no longer available/);
  await asUser(U.admin, `update public.free_offers set ends_at = '2026-12-31' where id = $1`, [fo.id]);
  await asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [fo.id]);
  await rejects(placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "cod"), /Cash on Delivery is not available with a free item/);
  await asUser(U.admin, `update public.free_offers set cod_allowed = true where id = $1`, [fo.id]);
  await asAuth(U.cust, `select public.set_cart_free_offer($1) r`, [fo.id]);
  const o = await placeV3(U.cust, ADDR, { [V.t1k]: 1 }, "cod");
  assert.equal(o.free_offer.id, fo.id);
  await admin(o.order_id, "cancelled", "test");
  await asUser(U.admin, `update public.free_offers set is_enabled = false where id = $1`, [fo.id]);
});

test("controls rollback: refuses while switches are changed; once reset it runs and orders stay untouched", async () => {
  const rb = readFileSync(path.join(here, "..", "rollback", "20261128100000_inventory_delivery_controls_rollback.sql"), "utf8");
  await db.exec("begin");
  try { await rejects(db.exec(rb), /Rollback refused/); } finally { await db.exec("rollback"); }
  const before = await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`);
  await db.exec("begin");
  try {
    await db.exec(`update public.free_offers set starts_at = null, ends_at = null, cod_allowed = false; update public.inventory set low_stock_threshold = 0;`);
    await db.exec(rb);
    assert.equal((await one(`select to_regclass('public.inventory_reservations') t`)).t, null);
    assert.deepEqual(await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`), before);
  } finally { await db.exec("rollback"); }
});

// ---- 1 Dec 2026: Instant + Advance delivery, checkout groups (one payment), Advance bookings ------------------------
const IA = "e0000000-0000-4000-8000-000000000021", IA2 = "e0000000-0000-4000-8000-000000000022";
const IA_ADDR = id(410), IA_ADDR2 = id(411), IA_NOW = "2026-12-02 09:00+05:30";
async function modeCart(user, lines) {
  await db.query(`insert into public.carts(user_id) values ($1) on conflict do nothing`, [user]);
  const c = await one(`select id from public.carts where user_id=$1`, [user]);
  await db.query(`delete from public.cart_items where cart_id=$1`, [c.id]);
  for (const [variant, qty, mode] of lines)
    await db.query(`insert into public.cart_items(cart_id, variant_id, quantity, delivery_mode) values ($1,$2,$3,$4)`, [c.id, variant, qty, mode]);
  return c.id;
}
const basketOf = async (user) => (await db.query(`select ci.variant_id, ci.quantity::int q, ci.delivery_mode m from public.cart_items ci join public.carts c on c.id=ci.cart_id where c.user_id=$1 order by ci.variant_id, ci.delivery_mode nulls first`, [user])).rows;
const checkout = (user, addr, { zone = ZONE, method = "cod", expected = null, key = `key-${Math.random().toString(36).slice(2, 12)}`, advDate = "2026-12-04", now = IA_NOW } = {}) =>
  as(null, async () => (await one(`select public.create_checkout_group($1,$2,$3,$4,null,null,$5::date,null,$6::date,$7,null,$8) r`,
    [user, addr, zone, method, "2026-12-02", advDate, expected, key])).r, { now });
const groupPay = (user, gid, rzp, amount) => as(null, async () => (await one(`select public.attach_razorpay_group($1,$2,$3,$4) r`, [user, gid, rzp, amount])).r);
const childrenOf = async (gid) => (await db.query(`select id, delivery_type, status, payment_status, delivery_fee_paise fee, total_paise from public.orders where checkout_group_id=$1 order by delivery_type desc`, [gid])).rows;
const linesOf = async (oid) => (await db.query(`select variant_id, quantity::int q, fulfilment_status f from public.order_items where order_id=$1 and promo_type is null order by created_at, id`, [oid])).rows;
const setStock = (v, onHand, tracked = true) => db.exec(`insert into public.inventory(variant_id, quantity_on_hand, quantity_reserved) values ('${v}', ${onHand}, 0)
  on conflict (variant_id) do update set quantity_on_hand = ${onHand}, quantity_reserved = 0;
  update public.inventory_reservations set status = 'released' where variant_id = '${v}' and status = 'held';
  update public.product_variants set track_stock = ${tracked} where id = '${v}';`);

test("IA setup: two fresh customers; banana tracked with 5 in stock; tomato untracked", async () => {
  await db.exec(`insert into auth.users(id) values ('${IA}'),('${IA2}');
    insert into public.profiles(id, full_name) values ('${IA}','IA One'),('${IA2}','IA Two');
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${IA_ADDR}','${IA}','IA','9000000021','21 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056),
             ('${IA_ADDR2}','${IA2}','IA2','9000000022','22 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056);
    update public.products set instant_delivery_enabled = true, next_day_delivery_enabled = true where id in ('${P.tomato}','${P.banana}');`);
  await setStock(V.banana, 5);
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 0 });
});

test("IA 1-4: a basket line only takes a mode the product allows; Instant needs stock for tracked sizes", async () => {
  await db.exec(`update public.products set next_day_delivery_enabled = false where id = '${P.tomato}'`);
  await rejects(modeCart(IA, [[V.t1k, 1, "advance"]]), /not available for Advance delivery/);
  await modeCart(IA, [[V.t1k, 1, "instant"]]); // Instant only → Instant allowed
  await db.exec(`update public.products set next_day_delivery_enabled = true, instant_delivery_enabled = false where id = '${P.tomato}'`);
  await rejects(modeCart(IA, [[V.t1k, 1, "instant"]]), /not available for Instant delivery/);
  await modeCart(IA, [[V.t1k, 1, "advance"]]); // Advance only → Advance allowed
  await db.exec(`update public.products set instant_delivery_enabled = true where id = '${P.tomato}'`);
  await rejects(modeCart(IA, [[V.banana, 6, "instant"]]), /only 5 left for Instant delivery/);
  await modeCart(IA, [[V.banana, 6, "advance"]]); // Advance is allowed beyond stock (booking)
  await rejects(db.query(`insert into public.cart_items(cart_id, variant_id, quantity, delivery_mode) values ((select id from public.carts where user_id=$1),$2,1,'express')`, [IA, V.t1k]), /cart_items_delivery_mode_check/);
});

test("IA 5: the same size can sit in the basket as Instant and as Advance, as two lines; never merged", async () => {
  await modeCart(IA, [[V.t1k, 2, "instant"], [V.t1k, 3, "advance"]]);
  assert.deepEqual((await basketOf(IA)).map((r) => [r.q, r.m]), [[3, "advance"], [2, "instant"]]);
  await rejects(db.query(`insert into public.cart_items(cart_id, variant_id, quantity, delivery_mode) values ((select id from public.carts where user_id=$1),$2,1,'instant')`, [IA, V.t1k]), /cart_items_line_key|duplicate key/);
});

test("IA 6-7: a mixed basket becomes one checkout group with an Instant and an Advance order; delivery fee charged once", async () => {
  await modeCart(IA, [[V.banana, 2, "instant"], [V.t1k, 1, "instant"], [V.t250, 2, "advance"]]);
  const g = await checkout(IA, IA_ADDR, { zone: ZONE_FEE });
  assert.match(g.reference, /^TMG-20261202-[0-9A-F]{8}$/);
  const kids = await childrenOf(g.group_id);
  assert.deepEqual(kids.map((k) => [k.delivery_type, k.fee]), [["same_day", 3000], ["advance", 0]], "one fee, on the Instant order");
  assert.equal(g.total_paise, kids.reduce((s, k) => s + k.total_paise, 0));
  assert.equal(g.total_paise, 2 * 6000 + 4000 + 2 * 1000 + 3000, "goods + one delivery fee");
  assert.deepEqual(await basketOf(IA), [], "the whole basket was used");
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 2 }, "Instant banana reserved");
  assert.deepEqual((await linesOf(kids[0].id)).map((l) => l.f).sort(), [null, "reserved"], "tracked line reserved; untracked line has no status");
  const types = await one(`select delivery_type d, delivery_date::text dt from public.orders where id=$1`, [kids[1].id]);
  assert.deepEqual(types, { d: "advance", dt: "2026-12-04" });
  for (const k of kids) await admin(k.id, "cancelled", "test");
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 0 }, "cancelling releases the Instant reservation");
});

test("IA 8: free delivery is judged on the combined basket, not per order", async () => {
  await db.exec(`update public.delivery_zones set free_delivery_min_paise = 10000 where id = '${ZONE_FEE}'`);
  await modeCart(IA, [[V.t1k, 1, "instant"], [V.t1k, 2, "advance"]]); // 4000 + 8000 = 12000 ≥ 10000
  const g = await checkout(IA, IA_ADDR, { zone: ZONE_FEE });
  assert.equal(g.delivery_fee_paise, 0);
  assert.deepEqual((await childrenOf(g.group_id)).map((k) => k.fee), [0, 0]);
  assert.equal(g.total_paise, 12000);
  for (const k of await childrenOf(g.group_id)) await admin(k.id, "cancelled", "test");
  await db.exec(`update public.delivery_zones set free_delivery_min_paise = null where id = '${ZONE_FEE}'`);
});

test("IA 9: a repeated submission (same key) returns the same checkout and creates nothing new", async () => {
  await modeCart(IA, [[V.t1k, 1, "instant"], [V.t250, 1, "advance"]]);
  const g = await checkout(IA, IA_ADDR, { key: "double-tap-0001" });
  const before = await one(`select count(*)::int n from public.orders where user_id=$1`, [IA]);
  const again = await checkout(IA, IA_ADDR, { key: "double-tap-0001" });
  assert.equal(again.group_id, g.group_id);
  assert.equal(again.duplicate, true);
  assert.equal((await one(`select count(*)::int n from public.orders where user_id=$1`, [IA])).n, before.n);
  for (const k of await childrenOf(g.group_id)) await admin(k.id, "cancelled", "test");
});

test("IA 10-11: a changed total or an Instant stock race refuses the whole checkout; nothing is created or reserved", async () => {
  await modeCart(IA, [[V.banana, 3, "instant"], [V.t250, 1, "advance"]]);
  const groupsBefore = (await one(`select count(*)::int n from public.checkout_groups where user_id=$1`, [IA])).n;
  await rejects(checkout(IA, IA_ADDR, { expected: 1 }), /Prices or offers changed/);
  assert.equal((await basketOf(IA)).length, 2, "basket intact");
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 0 }, "nothing reserved");
  const other = await sameDay(IA2, IA_ADDR2, { [V.banana]: 3 }); // someone else takes 3 of 5 first
  await rejects(checkout(IA, IA_ADDR), /Only 2 left of Banana/);
  assert.equal((await basketOf(IA)).length, 2, "basket intact after the race");
  assert.equal((await one(`select count(*)::int n from public.checkout_groups where user_id=$1`, [IA])).n, groupsBefore, "no checkout group was created");
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 3 }, "only the other customer's reservation");
  await admin(other.order_id, "cancelled", "test");
});

test("IA 12: Advance at zero stock is booked as awaiting procurement; no stock is reserved and none goes negative", async () => {
  await setStock(V.banana, 0);
  await modeCart(IA, [[V.banana, 4, "advance"]]);
  await rejects(modeCart(IA2, [[V.banana, 1, "instant"]]), /only 0 left for Instant/);
  const g = await checkout(IA, IA_ADDR);
  const [adv] = await childrenOf(g.group_id);
  assert.equal(adv.delivery_type, "advance");
  assert.deepEqual(await linesOf(adv.id), [{ variant_id: V.banana, q: 4, f: "awaiting_procurement" }]);
  assert.deepEqual(await stockOf(V.banana), { h: 0, r: 0 });
  assert.equal((await one(`select count(*)::int n from public.inventory_reservations where order_id=$1`, [adv.id])).n, 0);
  await admin(adv.id, "cancelled", "test");
  assert.deepEqual(await stockOf(V.banana), { h: 0, r: 0 }, "cancelling an unallocated booking releases nothing");
});

test("IA 13: allocation gives arriving stock to the oldest booking first, never skips one, never allocates twice", async () => {
  await setStock(V.banana, 0);
  await modeCart(IA, [[V.banana, 3, "advance"]]);
  const g1 = await checkout(IA, IA_ADDR);
  await modeCart(IA2, [[V.banana, 1, "advance"]]);
  const g2 = await checkout(IA2, IA_ADDR2);
  const [o1] = await childrenOf(g1.group_id), [o2] = await childrenOf(g2.group_id);
  const alloc = (actor) => as(null, async () => (await one(`select public.allocate_incoming_inventory($1,$2) r`, [actor, V.banana])).r);
  await rejects(alloc(U.cust), /Not authorized/);
  await db.exec(`update public.inventory set quantity_on_hand = 2 where variant_id = '${V.banana}'`); // 2 arrive: not enough for the oldest (3)
  assert.deepEqual(await alloc(U.admin), { allocated_lines: 0, allocated_quantity: 0, still_waiting: 2 }, "strict first-in, first-out: the newer booking of 1 does not jump the queue");
  await db.exec(`update public.inventory set quantity_on_hand = 4 where variant_id = '${V.banana}'`);
  assert.deepEqual(await alloc(U.admin), { allocated_lines: 2, allocated_quantity: 4, still_waiting: 0 });
  assert.deepEqual(await alloc(U.admin), { allocated_lines: 0, allocated_quantity: 0, still_waiting: 0 }, "re-running allocates nothing twice");
  assert.deepEqual(await stockOf(V.banana), { h: 4, r: 4 });
  assert.equal((await linesOf(o1.id))[0].f, "allocated");
  assert.equal((await one(`select count(*)::int n from public.audit_logs where action='booking_allocated' and entity_id in ($1,$2)`, [o1.id, o2.id])).n, 2);
  await admin(o2.id, "cancelled", "test");
  assert.deepEqual(await stockOf(V.banana), { h: 4, r: 3 }, "cancelling an allocated booking releases its stock");
  await admin(o1.id, "cancelled", "test");
  assert.deepEqual(await stockOf(V.banana), { h: 4, r: 0 });
});

test("IA 14-16: one Razorpay payment for the group; wrong amount, failure and duplicate events never mark it paid twice", async () => {
  await setStock(V.banana, 5);
  await modeCart(IA, [[V.banana, 1, "instant"], [V.t1k, 1, "advance"]]);
  const g = await checkout(IA, IA_ADDR, { method: "razorpay" });
  await rejects(groupPay(IA2, g.group_id, "order_GRPtest0001", g.total_paise), /Checkout not found/);
  await rejects(groupPay(IA, g.group_id, "order_GRPtest0001", g.total_paise - 1), /does not match/);
  assert.equal((await groupPay(IA, g.group_id, "order_GRPtest0001", g.total_paise)).razorpay_order_id, "order_GRPtest0001");
  assert.deepEqual(await groupPay(IA, g.group_id, "order_GRPtest0002", g.total_paise), { razorpay_order_id: "order_GRPtest0001", reused: true });
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G1", amount: g.total_paise - 1, outcome: "captured", event: "evt_g_0" })).result, "amount_mismatch");
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G0", outcome: "failed", event: "evt_g_1", type: "payment.failed" })).result, "failed");
  assert.deepEqual((await childrenOf(g.group_id)).map((k) => k.payment_status), ["failed", "failed"]);
  const ok = await pay({ source: "verify", rzpOrder: "order_GRPtest0001", rzpPay: "pay_G1", amount: g.total_paise, outcome: "captured" });
  assert.equal(ok.result, "paid");
  assert.deepEqual((await childrenOf(g.group_id)).map((k) => k.payment_status), ["paid", "paid"], "both orders paid by one payment");
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G1", amount: g.total_paise, outcome: "captured", event: "evt_g_2" })).result, "already_paid");
  assert.deepEqual(await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G1", amount: g.total_paise, outcome: "captured", event: "evt_g_2" }), { duplicate: true });
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G0", outcome: "failed", event: "evt_g_3", type: "payment.failed" })).result, "ignored_paid");
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", rzpPay: "pay_G9", amount: g.total_paise, outcome: "captured", event: "evt_g_4" })).result, "duplicate_payment_refund_required");
  assert.deepEqual(await one(`select payment_status s, provider_payment_id p from public.checkout_groups where id=$1`, [g.group_id]), { s: "paid", p: "pay_G1" });
  // 17: partial fulfilment — the Advance order is cancelled after payment; the refund is flagged and a partial refund recorded
  const kids = await childrenOf(g.group_id);
  assert.equal((await admin(kids[1].id, "cancelled", "out of season")).r.refund_required, true);
  assert.equal((await admin(kids[0].id, "confirmed")).r.status, "confirmed", "the Instant order carries on");
  assert.equal((await pay({ rzpOrder: "order_GRPtest0001", outcome: "refunded", refunded: kids[1].total_paise, event: "evt_g_5", type: "refund.processed" })).result, "partially_refunded");
  await admin(kids[0].id, "cancelled", "test");
});

test("IA 18: an unpaid online checkout expires: both orders cancelled, stock released, items back in the basket with their modes", async () => {
  await setStock(V.banana, 5);
  await modeCart(IA2, [[V.banana, 2, "instant"], [V.t1k, 1, "advance"]]);
  const g = await checkout(IA2, IA_ADDR2, { method: "razorpay" });
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 2 });
  for (const k of await childrenOf(g.group_id))
    assert.equal((await as(null, async () => (await one(`select public.expire_unpaid_online_order($1,$2) r`, [k.id, "Online payment not completed"])).r)).expired, true);
  assert.deepEqual((await childrenOf(g.group_id)).map((k) => k.status), ["cancelled", "cancelled"]);
  assert.deepEqual(await stockOf(V.banana), { h: 5, r: 0 });
  assert.deepEqual((await basketOf(IA2)).map((r) => [r.variant_id, r.q, r.m]).sort(), [[V.t1k, 1, "advance"], [V.banana, 2, "instant"]].sort());
  assert.equal((await one(`select payment_status s from public.checkout_groups where id=$1`, [g.group_id])).s, "cancelled");
  await rejects(groupPay(IA2, g.group_id, "order_GRPexpired01", g.total_paise), /not waiting for an online payment/);
});

test("IA 19: customers see only their own checkout groups; nobody writes them directly; group functions are server-only", async () => {
  const mine = await as(IA, async () => (await db.query(`select user_id from public.checkout_groups`)).rows, { role: "authenticated", now: NOW });
  assert.ok(mine.length > 0 && mine.every((r) => r.user_id === IA));
  await rejects(asUser(IA, `insert into public.checkout_groups(reference, user_id, idempotency_key, payment_method, total_paise) values ('x',$1,'k-12345678','cod',0)`, [IA]), /permission denied|row-level security/);
  await rejects(asUser(IA, `update public.checkout_groups set payment_status='paid'`), /permission denied/);
  for (const sig of ["public.create_checkout_group(uuid,uuid,uuid,text,text,uuid,date,uuid,date,integer,text,text)", "public.attach_razorpay_group(uuid,uuid,text,integer)", "public.allocate_incoming_inventory(uuid,uuid)"]) {
    const p = await one(`select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`, [sig]);
    assert.deepEqual(p, { a: false, u: false, s: true }, sig);
  }
  const slots = await as(null, async () => (await db.query(`select slot_id, remaining from public.get_available_delivery_slots($1,'2026-12-02','same_day')`, [ZONE])).rows, { role: "anon", now: "2026-12-02 11:00+05:30" });
  assert.equal(slots.length, 0, "today's Morning slot has ended by 11:00");
  const later = await as(null, async () => (await db.query(`select slot_id, remaining from public.get_available_delivery_slots($1,'2026-12-09','advance')`, [ZONE])).rows, { role: "anon", now: IA_NOW });
  assert.deepEqual(later.map((s) => s.slot_id), [SLOT]);
});

test("IA 20: older baskets keep working: lines without a mode use the single-order checkout; guest merge keeps modes apart", async () => {
  await cartOf(IA, { [V.t1k]: 1 });
  await rejects(checkout(IA, IA_ADDR), /Choose Instant or Advance/);
  const legacy = await as(null, async () => (await one(`select public.create_order_from_cart_v3($1,$2,$3,null,'cod',null,'2026-12-04'::date,'advance',null,null) r`, [IA, IA_ADDR, ZONE])).r, { now: IA_NOW });
  assert.ok(legacy.order_id);
  assert.equal((await one(`select checkout_group_id g from public.orders where id=$1`, [legacy.order_id])).g, null);
  await admin(legacy.order_id, "cancelled", "test");
  await modeCart(IA, [[V.t1k, 2, "instant"]]);
  const m = await as(IA, async () => (await one(`select public.merge_guest_cart($1,$2::jsonb) r`, ["merge-ia-0001", JSON.stringify([
    { variant_id: V.t1k, quantity: 3, delivery_mode: "instant" }, { variant_id: V.t1k, quantity: 1, delivery_mode: "advance" }, { variant_id: V.banana, quantity: 50, delivery_mode: "instant" }])])).r, { role: "authenticated", now: IA_NOW });
  assert.equal(m.applied, 2);
  assert.equal(m.skipped[0].reason, "mode_not_available", "Instant beyond stock is skipped, the rest merges");
  assert.deepEqual((await basketOf(IA)).map((r) => [r.q, r.m]), [[1, "advance"], [5, "instant"]]);
});

test("IA rollback: refuses while checkout groups exist; runs once they are gone and orders stay untouched", async () => {
  const rb = readFileSync(path.join(here, "..", "rollback", "20261201100000_instant_advance_checkout_rollback.sql"), "utf8");
  await db.exec("begin");
  try { await rejects(db.exec(rb), /Rollback refused/); } finally { await db.exec("rollback"); }
  const before = await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`);
  await db.exec("begin");
  try {
    await db.exec(`update public.orders set checkout_group_id = null; delete from public.checkout_groups;
      update public.order_items set fulfilment_status = null where fulfilment_status in ('awaiting_procurement','allocated');
      delete from public.cart_items where delivery_mode = 'advance';`);
    // newer migrations are rolled back first (2 Dec, then 1 Dec)
    await db.exec(readFileSync(path.join(here, "..", "rollback", "20261202100000_auto_confirm_bargain_orders_rollback.sql"), "utf8"));
    await db.exec(rb);
    assert.equal((await one(`select to_regclass('public.checkout_groups') t`)).t, null);
    assert.equal((await one(`select count(*)::int n from information_schema.columns where table_name='cart_items' and column_name='delivery_mode'`)).n, 0);
    assert.deepEqual(await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`), before);
  } finally { await db.exec("rollback"); }
});

// ---- 2 Dec 2026: auto-confirmation, Advance booking limits, prepaid bulk (bargain) orders, notification outbox -------
const AC = "e0000000-0000-4000-8000-000000000031", AC2 = "e0000000-0000-4000-8000-000000000032";
const AC_ADDR = id(420), AC_ADDR2 = id(421);
const autoConfirm = (on) => db.exec(`update public.store_settings set value = '{"value": ${on}}' where key = 'auto_confirm_orders'`);
const statusOf = async (oid) => one(`select status, payment_status from public.orders where id=$1`, [oid]);
const outbox = async (entity) => (await db.query(`select event, status from public.notification_outbox where entity_id=$1 order by created_at, event`, [entity])).rows;
const bargainSubmit = (user, kg, offer) => as(user, async () => (await one(`select public.submit_bargain_request($1,$2,$3,null) r`, [V.t1k, kg, offer])).r, { role: "authenticated", now: IA_NOW });
const bargainAdmin = (bid, action, counter = null, expires = null, reason = null) =>
  as(U.admin, async () => (await one(`select public.admin_respond_bargain($1,$2,$3,$4,$5) r`, [bid, action, counter, reason, expires])).r, { role: "authenticated", now: IA_NOW });
const bargainOrder = (user, bid, addr, type = "advance", date = "2026-12-05") =>
  as(null, async () => (await one(`select public.create_bargain_order($1,$2,$3,$4,$5,$6::date,null) r`, [user, bid, addr, ZONE, type, date])).r, { now: IA_NOW });

test("AC setup: two customers; auto-confirmation on", async () => {
  await db.exec(`insert into auth.users(id) values ('${AC}'),('${AC2}');
    insert into public.profiles(id, full_name) values ('${AC}','AC One'),('${AC2}','AC Two');
    insert into public.addresses(id, user_id, recipient_name, phone, address_line1, area, city, state, pincode, latitude, longitude)
      values ('${AC_ADDR}','${AC}','AC','9000000031','31 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056),
             ('${AC_ADDR2}','${AC2}','AC2','9000000032','32 Test St','Lingampally','Hyderabad','Telangana','',17.53,78.3056);
    update public.products set instant_delivery_enabled = true, next_day_delivery_enabled = true, bargain_enabled = true;
    update public.store_settings set value = '{"value": true}' where key = 'bargain_enabled';`);
  await autoConfirm(true);
  await setStock(V.banana, 5);
});

test("AC 1: Instant COD with stock is confirmed automatically; the decision is audited and a dry-run notification recorded", async () => {
  await modeCart(AC, [[V.banana, 2, "instant"]]);
  const g = await checkout(AC, AC_ADDR);
  const [o] = await childrenOf(g.group_id);
  assert.equal((await statusOf(o.id)).status, "confirmed");
  assert.equal((await one(`select count(*)::int n from public.audit_logs where action='order_auto_confirmed' and entity_id=$1`, [o.id])).n, 1);
  assert.deepEqual(await outbox(o.id), [{ event: "order_confirmed", status: "dry_run" }]);
  await admin(o.id, "cancelled", "test");
});

test("AC 2: Advance with stock is confirmed; Advance without stock waits (Awaiting stock) and is confirmed when stock is allocated", async () => {
  await setStock(V.banana, 2);
  await modeCart(AC, [[V.banana, 2, "advance"]]);
  const [a] = await childrenOf((await checkout(AC, AC_ADDR)).group_id);
  assert.equal((await statusOf(a.id)).status, "confirmed", "stock reserved, so confirmed");
  await modeCart(AC2, [[V.banana, 3, "advance"]]);
  const [b] = await childrenOf((await checkout(AC2, AC_ADDR2)).group_id);
  assert.equal((await statusOf(b.id)).status, "pending", "nothing reserved: waits for stock, never confirmed on submission");
  await db.exec(`update public.inventory set quantity_on_hand = 5 where variant_id = '${V.banana}'`);
  await as(null, () => one(`select public.allocate_incoming_inventory($1,$2) r`, [U.admin, V.banana]));
  assert.equal((await statusOf(b.id)).status, "confirmed", "confirmed once its stock was allocated");
  for (const x of [a, b]) await admin(x.id, "cancelled", "test");
});

test("AC 3: online orders are never confirmed before a verified payment; the switch turns automation off", async () => {
  await setStock(V.banana, 5);
  await modeCart(AC, [[V.banana, 1, "instant"]]);
  const g = await checkout(AC, AC_ADDR, { method: "razorpay" });
  const [o] = await childrenOf(g.group_id);
  assert.equal((await statusOf(o.id)).status, "pending");
  await groupPay(AC, g.group_id, "order_ACtest00001", g.total_paise);
  await pay({ rzpOrder: "order_ACtest00001", rzpPay: "pay_AC0", outcome: "failed", event: "evt_ac_0", type: "payment.failed" });
  assert.equal((await statusOf(o.id)).status, "pending", "a failed payment confirms nothing");
  await pay({ source: "verify", rzpOrder: "order_ACtest00001", rzpPay: "pay_AC1", amount: g.total_paise, outcome: "captured" });
  assert.deepEqual(await statusOf(o.id), { status: "confirmed", payment_status: "paid" });
  await admin(o.id, "cancelled", "test");
  await autoConfirm(false);
  await modeCart(AC, [[V.banana, 1, "instant"]]);
  const [p] = await childrenOf((await checkout(AC, AC_ADDR)).group_id);
  assert.equal((await statusOf(p.id)).status, "pending", "switch off: staff confirm by hand as before");
  await admin(p.id, "cancelled", "test");
  await autoConfirm(true);
});

test("AC 4: Advance booking limit — bookings beyond stock are capped per size; the limit counts open bookings only", async () => {
  await setStock(V.banana, 0);
  await db.exec(`update public.product_variants set advance_booking_limit = 4 where id = '${V.banana}'`);
  await modeCart(AC, [[V.banana, 3, "advance"]]);
  const [a] = await childrenOf((await checkout(AC, AC_ADDR)).group_id);
  await modeCart(AC2, [[V.banana, 2, "advance"]]);
  await rejects(checkout(AC2, AC_ADDR2), /Only 1 more of Banana \(1 dozen\) can be booked/);
  await modeCart(AC2, [[V.banana, 1, "advance"]]);
  const [b] = await childrenOf((await checkout(AC2, AC_ADDR2)).group_id);
  await admin(a.id, "cancelled", "test");
  await modeCart(AC, [[V.banana, 3, "advance"]]);
  const [c] = await childrenOf((await checkout(AC, AC_ADDR)).group_id);
  assert.ok(c.id, "a cancelled booking frees its place");
  for (const x of [b, c]) await admin(x.id, "cancelled", "test");
  await db.exec(`update public.product_variants set advance_booking_limit = null where id = '${V.banana}'`);
});

test("AC 5: bulk offer — accepted means Awaiting payment, not an order; customer notified (dry run)", async () => {
  const req = await bargainSubmit(AC, 10, 30000);
  assert.deepEqual((await outbox(req.id)).map((x) => x.event), ["bargain_submitted"]);
  await bargainAdmin(req.id, "approve");
  const b = await one(`select status, payment_due_at is not null due, order_id from public.bargain_requests where id=$1`, [req.id]);
  assert.deepEqual(b, { status: "approved", due: true, order_id: null });
  assert.equal((await one(`select count(*)::int n from public.orders where bargain_request_id=$1`, [req.id])).n, 0, "admin acceptance creates no order");
  assert.deepEqual((await outbox(req.id)).map((x) => x.event).sort(), ["bargain_accepted", "bargain_submitted"]);
  assert.ok((await outbox(req.id)).every((x) => x.status === "dry_run"), "nothing is sent");
  globalThis.__acBid = req.id;
});

test("AC 6: bulk order is prepaid only, one per offer, and confirmed only after a verified payment", async () => {
  const bid = globalThis.__acBid;
  await rejects(bargainOrder(AC2, bid, AC_ADDR2), /Bulk offer not found/);
  const o = await bargainOrder(AC, bid, AC_ADDR);
  assert.equal(o.total_paise, 30000, "the negotiated price; delivery free above the area minimum");
  const again = await bargainOrder(AC, bid, AC_ADDR);
  assert.equal(again.order_id, o.order_id);
  assert.equal(again.duplicate, true);
  assert.deepEqual(await statusOf(o.order_id), { status: "pending", payment_status: "pending" });
  await rejects(db.query(`update public.orders set payment_method='cod' where id=$1`, [o.order_id]), /orders_bargain_prepaid_only/);
  await rejects(admin(o.order_id, "confirmed"), /waiting for its online payment/);
  const q = await as(U.packer, async () => (await one(`select public.packer_queue() r`)).r, { role: "authenticated", now: NOW });
  assert.ok(!(q || []).some((x) => x.id === o.order_id), "never sent to packing before payment");
  await attach(AC, o.order_id, "order_ACbulk00001", o.total_paise);
  assert.equal((await pay({ rzpOrder: "order_ACbulk00001", rzpPay: "pay_B1", amount: o.total_paise - 1, outcome: "captured", event: "evt_b_0" })).result, "amount_mismatch");
  assert.equal((await statusOf(o.order_id)).status, "pending");
  await pay({ source: "verify", rzpOrder: "order_ACbulk00001", rzpPay: "pay_B1", amount: o.total_paise, outcome: "captured" });
  assert.deepEqual(await statusOf(o.order_id), { status: "confirmed", payment_status: "paid" });
  assert.deepEqual(await pay({ rzpOrder: "order_ACbulk00001", rzpPay: "pay_B1", amount: o.total_paise, outcome: "captured", event: "evt_b_0" }), { duplicate: true });
  assert.equal((await pay({ rzpOrder: "order_ACbulk00001", rzpPay: "pay_B2", amount: o.total_paise, outcome: "captured", event: "evt_b_1" })).result, "duplicate_payment_refund_required");
  const ev = (await outbox(o.order_id)).map((x) => x.event).sort();
  assert.deepEqual(ev, ["order_confirmed", "payment_confirmed"]);
  await admin(o.order_id, "cancelled", "test");
});

test("AC 7: counter-offer accepted, then the payment window passes: offer expires, the unpaid order is cancelled and nothing enters the basket", async () => {
  const req = await bargainSubmit(AC2, 6, 20000);
  await bargainAdmin(req.id, "counter", 22000, "2026-12-03T00:00:00Z");
  assert.deepEqual((await outbox(req.id)).map((x) => x.event).sort(), ["bargain_countered", "bargain_submitted"]);
  await as(AC2, () => one(`select public.respond_bargain_request($1,'accept',null) r`, [req.id]), { role: "authenticated", now: IA_NOW });
  const o = await bargainOrder(AC2, req.id, AC_ADDR2);
  assert.equal(o.total_paise, 22000);
  await db.query(`delete from public.cart_items where cart_id=(select id from public.carts where user_id=$1)`, [AC2]);
  await db.query(`update public.bargain_requests set payment_due_at = now() - interval '1 minute' where id=$1`, [req.id]);
  assert.deepEqual(await as(null, async () => (await one(`select public.expire_bargain_offers() r`)).r), { expired: 1 });
  assert.equal((await statusOf(o.order_id)).status, "cancelled");
  assert.equal((await one(`select status from public.bargain_requests where id=$1`, [req.id])).status, "expired");
  assert.equal((await basketOf(AC2)).length, 0, "bulk items never go into the normal basket");
  await rejects(bargainOrder(AC2, req.id, AC_ADDR2), /not waiting for payment/);
});

test("AC 8: a payment that arrives after the bulk order was cancelled is recorded and flagged for refund, never lost", async () => {
  const req = await bargainSubmit(AC, 5, 18000);
  await bargainAdmin(req.id, "approve");
  const o = await bargainOrder(AC, req.id, AC_ADDR);
  await attach(AC, o.order_id, "order_AClate00001", o.total_paise);
  await as(null, () => one(`select public.expire_unpaid_online_order($1,'window passed') r`, [o.order_id]));
  const late = await pay({ rzpOrder: "order_AClate00001", rzpPay: "pay_L1", amount: o.total_paise, outcome: "captured", event: "evt_late_1" });
  assert.equal(late.result, "paid_after_cancellation_refund_required");
  assert.deepEqual(await statusOf(o.order_id), { status: "cancelled", payment_status: "paid" });
});

test("AC 9: stock gone between acceptance and payment — Instant is refused (no charge); Advance books it as awaiting stock", async () => {
  await db.exec(`update public.product_variants set track_stock = true where id = '${V.t1k}';
    insert into public.inventory(variant_id, quantity_on_hand, quantity_reserved) values ('${V.t1k}', 0, 0)
    on conflict (variant_id) do update set quantity_on_hand = 0, quantity_reserved = 0;`);
  const req = await bargainSubmit(AC2, 5, 18000);
  await bargainAdmin(req.id, "approve");
  await rejects(bargainOrder(AC2, req.id, AC_ADDR2, "same_day", "2026-12-02"), /out of stock/);
  assert.equal((await one(`select count(*)::int n from public.orders where bargain_request_id=$1`, [req.id])).n, 0, "nothing created, nothing to pay");
  const o = await bargainOrder(AC2, req.id, AC_ADDR2, "advance", "2026-12-06");
  assert.equal(o.fulfilment, "awaiting_procurement");
  await admin(o.order_id, "cancelled", "test");
  await db.exec(`update public.product_variants set track_stock = false where id = '${V.t1k}'`);
});

test("AC 10: customers cannot see or order another customer's offer; bulk and expiry functions are server-only; no client writes", async () => {
  const req = await bargainSubmit(AC, 7, 25000);
  const seen = await as(AC2, async () => (await db.query(`select id from public.bargain_requests where id=$1`, [req.id])).rows, { role: "authenticated", now: NOW });
  assert.equal(seen.length, 0);
  await rejects(bargainAdmin(req.id, "approve").then(() => as(AC2, () => one(`select public.admin_respond_bargain($1,'approve',null,null,null) r`, [req.id]), { role: "authenticated", now: IA_NOW })), /Admin access required/);
  for (const sig of ["public.create_bargain_order(uuid,uuid,uuid,uuid,text,date,uuid)", "public.expire_bargain_offers()"]) {
    const p = await one(`select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') u, has_function_privilege('service_role',$1,'execute') s`, [sig]);
    assert.deepEqual(p, { a: false, u: false, s: true }, sig);
  }
  await rejects(asUser(AC, `insert into public.notification_outbox(event, entity_type, entity_id) values ('x','order',$1)`, [req.id]), /permission denied/);
  await rejects(asUser(AC, `update public.bargain_requests set agreed_total_paise = 1 where id=$1`, [req.id]), /permission denied/);
  await rejects(mustAffect(asUser(AC, `update public.product_variants set advance_booking_limit = 999 where id=$1 returning id`, [V.banana])), /row-level security|permission denied/);
});

test("AC rollback: refuses while bulk orders exist; once they are unlinked it runs and orders stay untouched", async () => {
  const rb = readFileSync(path.join(here, "..", "rollback", "20261202100000_auto_confirm_bargain_orders_rollback.sql"), "utf8");
  await db.exec("begin");
  try { await rejects(db.exec(rb), /Rollback refused: bulk/); } finally { await db.exec("rollback"); }
  const before = await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`);
  await db.exec("begin");
  try {
    await db.exec(`update public.bargain_requests set order_id = null; update public.orders set bargain_request_id = null;`);
    await db.exec(rb);
    assert.equal((await one(`select to_regclass('public.notification_outbox') t`)).t, null);
    assert.deepEqual(await one(`select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i`), before);
  } finally { await db.exec("rollback"); }
});

// ---- 3 Dec 2026: Super Admin and Zone Admin (one Zone Admin per zone, own zone only) -------------------------------
const ZA1 = "e0000000-0000-4000-8000-000000000041", ZA2 = "e0000000-0000-4000-8000-000000000042", ZA_MGR = "e0000000-0000-4000-8000-000000000043";
const ZONE_B = id(230), SLOT_B = id(330);
const zaAssign = (actor, zone, user) => as(null, async () => (await one(`select public.admin_assign_zone_admin($1,$2,$3) r`, [actor, zone, user])).r);
const zaRemove = (actor, zone, reason = null) => as(null, async () => (await one(`select public.admin_remove_zone_admin($1,$2,$3) r`, [actor, zone, reason])).r);
const zaStatus = (actor, oid, s, reason = null) => as(null, async () => (await one(`select public.admin_update_order_status($1,$2,$3,$4) r`, [actor, oid, s, reason])).r);
const zaPrice = (actor, zone, variant, paise, reason = "Mandi rate went up") =>
  as(null, async () => (await one(`select public.zone_submit_price_change($1,$2,$3,$4,$5) r`, [actor, zone, variant, paise, reason])).r);
const zaDecide = (actor, req, approve, note = null) => as(null, async () => (await one(`select public.admin_decide_price_change($1,$2,$3,$4) r`, [actor, req, approve, note])).r);
let ZA_ORDER_A, ZA_ORDER_B;
async function zoneOrderCopy(zone, num) {
  const r = await one(`insert into public.orders select (json_populate_record(null::public.orders, (to_jsonb(o) || jsonb_build_object(
      'id', gen_random_uuid(), 'order_number', $2::text, 'delivery_zone_id', $1::uuid, 'delivery_slot_id', null, 'status', 'pending',
      'payment_status', 'pending', 'payment_method', 'cod', 'checkout_group_id', null, 'bargain_request_id', null))::json)).*
    from public.orders o order by o.created_at limit 1 returning id`, [zone, num]);
  return r.id;
}

test("ZA setup: second zone, two Zone Admin candidates and a manager; nobody is assigned yet", async () => {
  await autoConfirm(false);
  await db.exec(`insert into auth.users(id) values ('${ZA1}'),('${ZA2}'),('${ZA_MGR}');
    insert into public.profiles(id, full_name) values ('${ZA1}','Zone One'),('${ZA2}','Zone Two'),('${ZA_MGR}','Manager');
    insert into public.user_roles(user_id, role) values ('${ZA_MGR}','manager');
    insert into public.delivery_zones(id, name, areas, delivery_fee_paise, minimum_order_paise, is_active) values ('${ZONE_B}','BHEL',array['BHEL'],0,0,true);
    insert into public.delivery_slots(id, zone_id, label, starts_at, ends_at, max_orders, is_active) values ('${SLOT_B}','${ZONE_B}','Evening','16:00','20:00',5,true);`);
  ZA_ORDER_A = (await order({ date: "2026-12-05", now: NOW })).order_id;
  assert.ok(ZA_ORDER_A);
  ZA_ORDER_B = await zoneOrderCopy(ZONE_B, "TM-ZA-B-0001");
  assert.equal((await one(`select count(*)::int n from public.zone_admins`)).n, 0);
});

test("ZA 1: only a Super Admin assigns Zone Admins; one Zone Admin per zone; every change audited; clients cannot write", async () => {
  await rejects(zaAssign(ZA_MGR, ZONE, ZA1), /Only a Super Admin/);
  await rejects(zaAssign(ZA1, ZONE, ZA1), /Only a Super Admin/);
  assert.equal((await zaAssign(U.admin, ZONE, ZA1)).assigned, true);
  assert.equal((await zaAssign(U.admin, ZONE, ZA1)).unchanged, true, "assigning the same person again changes nothing");
  await rejects(zaAssign(U.admin, ZONE, ZA2), /already has a Zone Admin/);
  await rejects(db.query(`insert into public.zone_admins(zone_id, user_id) values ($1,$2)`, [ZONE, ZA2]), /duplicate key|unique/);
  assert.equal((await zaAssign(U.admin, ZONE_B, ZA2)).assigned, true);
  assert.equal((await one(`select count(*)::int n from public.audit_logs where action='zone_admin_assigned'`)).n, 2);
  await rejects(asUser(ZA1, `insert into public.zone_admins(zone_id, user_id) values ($1,$2)`, [ZONE_B, ZA1]), /permission denied|row-level security/);
  await rejects(mustAffect(asUser(ZA1, `update public.zone_admins set zone_id=$1 returning zone_id`, [ZONE_B])), /permission denied|row-level security/);
  for (const f of [`public.admin_assign_zone_admin($1,$2,$3)`, `public.admin_remove_zone_admin($1,$2,null)`])
    await rejects(asUser(U.admin, `select ${f}`, f.includes("$3") ? [U.admin, ZONE, ZA1] : [U.admin, ZONE]), /permission denied/);
  assert.deepEqual((await asUser(ZA1, `select zone_id from public.zone_admins`)).rows.map((r) => r.zone_id), [ZONE], "a Zone Admin sees only their own assignment");
  assert.equal((await asUser(U.cust, `select * from public.zone_admins`)).rows.length, 0);
  await rejects(as(null, () => db.query(`select * from public.zone_admins`), { role: "anon" }), /permission denied/);
  await rejects(as(null, () => db.query(`select * from public.zone_price_change_requests`), { role: "anon" }), /permission denied/);
  assert.equal((await asUser(U.admin, `select * from public.zone_admins`)).rows.length, 2);
});

test("ZA 2: a Zone Admin reads only their own zone's orders and lines; no profiles, payments, stock writes or other zones", async () => {
  const seen = (await asUser(ZA1, `select id, delivery_zone_id from public.orders`)).rows;
  assert.ok(seen.some((o) => o.id === ZA_ORDER_A));
  assert.ok(seen.every((o) => o.delivery_zone_id === ZONE), "never another zone's order");
  assert.equal((await one(`select count(*)::int n from public.orders where delivery_zone_id=$1`, [ZONE])).n, seen.length, "every order of the own zone");
  assert.deepEqual((await asUser(ZA2, `select id from public.orders`)).rows.map((r) => r.id), [ZA_ORDER_B]);
  assert.ok((await asUser(ZA1, `select id from public.order_items where order_id=$1`, [ZA_ORDER_A])).rows.length >= 1);
  assert.equal((await asUser(ZA2, `select id from public.order_items where order_id=$1`, [ZA_ORDER_A])).rows.length, 0);
  assert.deepEqual((await asUser(ZA1, `select id from public.profiles`)).rows.map((r) => r.id), [ZA1], "customer profiles stay hidden");
  assert.equal((await asUser(ZA1, `select id from public.payments`)).rows.length, 0);
  assert.equal((await asUser(ZA1, `select id from public.audit_logs`)).rows.length, 0);
  await rejects(mustAffect(asUser(ZA1, `update public.orders set status='confirmed' where id=$1 returning id`, [ZA_ORDER_A])), /row-level security|permission denied/);
  await rejects(mustAffect(asUser(ZA1, `update public.inventory set quantity_on_hand = 999 returning variant_id`)), /row-level security|permission denied/);
  await rejects(mustAffect(asUser(ZA1, `update public.product_variants set price_paise = 1 where id=$1 returning id`, [V.t250])), /row-level security|permission denied/);
  await rejects(mustAffect(asUser(ZA1, `update public.store_settings set value='{"value": false}' returning key`)), /row-level security|permission denied/);
});

test("ZA 3: order status — own zone only; a paid order can only be cancelled by a Super Admin; removal ends access", async () => {
  const r = await zaStatus(ZA1, ZA_ORDER_A, "confirmed");
  assert.equal(r.status, "confirmed");
  const log = await one(`select metadata from public.audit_logs where entity_id=$1 and action='order_status_updated' order by created_at desc limit 1`, [ZA_ORDER_A]);
  assert.equal(log.metadata.as_zone_admin, true, "audited as a Zone Admin action");
  await rejects(zaStatus(ZA1, ZA_ORDER_B, "confirmed"), /Not authorized/);
  await rejects(zaStatus(ZA2, ZA_ORDER_A, "processing"), /Not authorized/);
  await rejects(zaStatus(ZA1, id(999999), "confirmed"), /Not authorized/, "a missing order does not reveal anything to a Zone Admin");
  await rejects(zaStatus(U.cust, ZA_ORDER_A, "processing"), /Not authorized/);
  await db.query(`update public.orders set payment_status='paid' where id=$1`, [ZA_ORDER_B]);
  await rejects(zaStatus(ZA2, ZA_ORDER_B, "cancelled", "customer asked"), /Only a Super Admin can cancel an order that has been paid/);
  assert.equal((await zaStatus(ZA2, ZA_ORDER_B, "confirmed")).status, "confirmed");
  assert.equal((await zaStatus(ZA_MGR, ZA_ORDER_A, "processing")).status, "processing", "managers keep store-wide access");
  await rejects(zaRemove(ZA_MGR, ZONE_B), /Only a Super Admin/);
  assert.equal((await zaRemove(U.admin, ZONE_B, "moved to another store")).removed, true);
  await rejects(zaStatus(ZA2, ZA_ORDER_B, "processing"), /Not authorized/);
  assert.equal((await asUser(ZA2, `select id from public.orders`)).rows.length, 0);
  assert.equal((await one(`select count(*)::int n from public.audit_logs where action='zone_admin_removed'`)).n, 1);
  assert.equal((await zaAssign(U.admin, ZONE_B, ZA2)).assigned, true, "the zone can be given a new Zone Admin");
});

test("ZA 4: delivery slots — a Zone Admin adds and edits own-zone slots only and cannot delete them", async () => {
  await asUser(ZA1, `insert into public.delivery_slots(zone_id, label, starts_at, ends_at, max_orders, is_active) values ($1,'Late','18:00','21:00',3,true)`, [ZONE]);
  await rejects(asUser(ZA1, `insert into public.delivery_slots(zone_id, label, starts_at, ends_at, max_orders, is_active) values ($1,'Hijack','18:00','21:00',3,true)`, [ZONE_B]), /row-level security/);
  await mustAffect(asUser(ZA1, `update public.delivery_slots set max_orders = 4 where zone_id=$1 and label='Late' returning id`, [ZONE]));
  await rejects(mustAffect(asUser(ZA1, `update public.delivery_slots set max_orders = 99 where id=$1 returning id`, [SLOT_B])), /row-level security/);
  await rejects(asUser(ZA1, `update public.delivery_slots set zone_id=$1 where zone_id=$2 and label='Late'`, [ZONE_B, ZONE]), /row-level security/);
  await rejects(mustAffect(asUser(ZA1, `delete from public.delivery_slots where zone_id=$1 and label='Late' returning id`, [ZONE])), /row-level security|permission denied/);
  await rejects(mustAffect(asUser(ZA1, `update public.delivery_zones set delivery_fee_paise = 0 where id=$1 returning id`, [ZONE])), /row-level security|permission denied/);
});

test("ZA 5: price changes — Zone Admin submits for own zone; only a Super Admin approves; stale approvals refused", async () => {
  const price = async () => (await one(`select price_paise from public.product_variants where id=$1`, [V.t250])).price_paise;
  const p0 = await price();
  await rejects(zaPrice(ZA1, ZONE_B, V.t250, p0 + 200), /Only this zone's Zone Admin/);
  await rejects(zaPrice(U.admin, ZONE, V.t250, p0 + 200), /Only this zone's Zone Admin/);
  await rejects(zaPrice(ZA1, ZONE, V.t250, p0 + 200, ""), /reason/);
  await rejects(zaPrice(ZA1, ZONE, V.t250, 0), /valid new price/);
  const req = await zaPrice(ZA1, ZONE, V.t250, p0 + 200);
  assert.equal(req.status, "pending");
  assert.equal(await price(), p0, "nothing changes before approval");
  await rejects(zaPrice(ZA1, ZONE, V.t250, p0 + 300), /already waiting/);
  assert.equal((await asUser(ZA1, `select id from public.zone_price_change_requests`)).rows.length, 1);
  assert.equal((await asUser(ZA2, `select id from public.zone_price_change_requests`)).rows.length, 0);
  await rejects(asUser(ZA1, `insert into public.zone_price_change_requests(zone_id, variant_id, current_price_paise, proposed_price_paise, reason, requested_by) values ($1,$2,1,2,'self approve',$3)`, [ZONE, V.t250, ZA1]), /permission denied|row-level security/);
  await rejects(zaDecide(ZA_MGR, req.request_id, true), /Only a Super Admin/);
  await rejects(zaDecide(ZA1, req.request_id, true), /Only a Super Admin/);
  assert.equal((await zaDecide(U.admin, req.request_id, true)).status, "approved");
  assert.equal(await price(), p0 + 200);
  await rejects(zaDecide(U.admin, req.request_id, false), /already decided/);
  const stale = await zaPrice(ZA1, ZONE, V.t250, p0 + 500);
  await db.query(`update public.product_variants set price_paise = $2 where id=$1`, [V.t250, p0 + 100]);
  await rejects(zaDecide(U.admin, stale.request_id, true), /price changed after this request/);
  assert.equal((await zaDecide(U.admin, stale.request_id, false, "Market fell")).status, "rejected");
  await db.query(`update public.product_variants set price_paise = $2 where id=$1`, [V.t250, p0]);
  for (const f of [[`public.zone_submit_price_change($1,$2,$3,$4,$5)`, [ZA1, ZONE, V.t250, 1, "abc"]], [`public.admin_decide_price_change($1,$2,$3,null)`, [U.admin, stale.request_id, true]], [`public.admin_update_order_status($1,$2,$3,null)`, [ZA1, ZA_ORDER_A, "packed"]]])
    await rejects(asUser(ZA1, `select ${f[0]}`, f[1]), /permission denied/);
});

test("ZA rollback: refuses while Zone Admins exist; once removed it runs, and orders, slots and prices stay untouched", async () => {
  const rb = readFileSync(path.join(here, "..", "rollback", "20261203100000_zone_admins_rollback.sql"), "utf8");
  await db.exec("begin");
  try { await rejects(db.exec(rb), /Rollback refused: Zone Admins/); } finally { await db.exec("rollback"); }
  const snap = `select (select count(*)::int from public.orders) o, (select count(*)::int from public.order_items) i,
    (select count(*)::int from public.delivery_slots) s, (select sum(price_paise)::int from public.product_variants) p`;
  const before = await one(snap);
  await db.exec("begin");
  try {
    await db.exec(`delete from public.zone_admins; delete from public.zone_price_change_requests;`);
    await db.exec(rb);
    assert.equal((await one(`select to_regclass('public.zone_admins') t`)).t, null);
    assert.deepEqual(await one(snap), before);
    assert.equal((await admin(ZA_ORDER_A, "packed")).r.status, "packed", "the restored order status function still works for admins");
    await rejects(zaStatus(ZA1, ZA_ORDER_B, "processing"), /Not authorized/);
  } finally { await db.exec("rollback"); }
});

// ---- 4 Dec 2026: one delivery zone with several areas (combine active zones) ------------------------------------
const ZM = { a: id(240), b: id(241), c: id(242), off: id(243) };
const merge = (actor, target, name = null) => as(null, async () => (await one(`select public.admin_merge_delivery_zones($1,$2,$3) r`, [actor, target, name])).r);
test("zones: a Super Admin combines the active zones into one zone with all areas; others switched off; orders untouched", async () => {
  await db.query(`update public.delivery_zones set is_active = false`);
  await db.exec(`delete from public.zone_admins;
    insert into public.delivery_zones(id, name, areas, delivery_fee_paise, free_delivery_min_paise, minimum_order_paise, is_active) values
      ('${ZM.a}','Beeramguda',array['Beeramguda'],3000,24900,0,true),('${ZM.b}','RC Puram',array['RC Puram'],3000,24900,0,true),
      ('${ZM.c}','MIG / Old Lingampally',array['MIG','Old Lingampally','beeramguda'],3000,24900,0,true),('${ZM.off}','Gachibowli',array['Gachibowli'],0,null,0,false);`);
  const orders = await one(`select count(*)::int n, string_agg(id::text || delivery_zone_id::text, ',' order by id) s from public.orders`);
  await rejects(merge(ZA_MGR, ZM.a), /Only a Super Admin/);
  await rejects(merge(ZA1, ZM.a), /Only a Super Admin/);
  await rejects(merge(U.admin, ZM.off), /active zone/);
  await rejects(asUser(U.admin, `select public.admin_merge_delivery_zones($1,$2,null)`, [U.admin, ZM.a]), /permission denied/);
  // a different fee blocks the merge and changes nothing
  await db.query(`update public.delivery_zones set delivery_fee_paise = 2000 where id=$1`, [ZM.b]);
  await rejects(merge(U.admin, ZM.a), /different delivery fee/);
  assert.equal((await one(`select count(*)::int n from public.delivery_zones where is_active`)).n, 3);
  await db.query(`update public.delivery_zones set delivery_fee_paise = 3000 where id=$1`, [ZM.b]);
  // an active slot on another zone blocks it too
  await db.query(`insert into public.delivery_slots(id, zone_id, label, starts_at, ends_at, max_orders, is_active) values ($1,$2,'Eve','16:00','19:00',5,true)`, [id(340), ZM.b]);
  await rejects(merge(U.admin, ZM.a), /active delivery slots/);
  await db.query(`update public.delivery_slots set is_active = false where id=$1`, [id(340)]);
  const r = await merge(U.admin, ZM.a, "Main delivery zone");
  assert.equal(r.switched_off, 2);
  const z = await one(`select name, areas, is_active, delivery_fee_paise, free_delivery_min_paise from public.delivery_zones where id=$1`, [ZM.a]);
  assert.equal(z.name, "Main delivery zone");
  assert.deepEqual(z.areas, ["Beeramguda", "MIG", "Old Lingampally", "RC Puram"], "every area kept once, nothing invented");
  assert.equal(z.is_active, true);
  assert.equal(z.delivery_fee_paise, 3000);
  assert.deepEqual((await db.query(`select id from public.delivery_zones where is_active`)).rows.map((x) => x.id), [ZM.a], "one active zone");
  assert.equal((await one(`select is_active from public.delivery_zones where id=$1`, [ZM.b])).is_active, false, "switched off, not deleted");
  assert.deepEqual(await one(`select count(*)::int n, string_agg(id::text || delivery_zone_id::text, ',' order by id) s from public.orders`), orders, "orders untouched");
  const log = await one(`select metadata from public.audit_logs where action='delivery_zones_combined' order by created_at desc limit 1`);
  assert.deepEqual(log.metadata.switched_off_zone_names.sort(), ["MIG / Old Lingampally", "RC Puram"]);
  assert.equal((await merge(U.admin, ZM.a)).switched_off, 0, "running it again changes nothing");
});
