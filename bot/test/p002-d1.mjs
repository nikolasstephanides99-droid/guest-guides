// P0-02 atomicity checks on a LOCAL D1 emulation (Miniflare/workerd via wrangler's getPlatformProxy, in-memory,
// scratch config in a temp dir). It never contacts Cloudflare D1: no account, no remote, no repo wrangler.toml.
// Run: npm run test:d1
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
process.env.WRANGLER_SEND_METRICS = "false";
const { getPlatformProxy } = await import("wrangler");
const brain = await import("../src/brain.js");
const db = await import("../src/db.js");

const dir = mkdtempSync(join(tmpdir(), "p002-d1-"));
writeFileSync(join(dir, "wrangler.toml"), `name = "scratch-d1-test"\nmain = "x.js"\ncompatibility_date = "2025-11-01"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "scratch"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\n`);
writeFileSync(join(dir, "x.js"), "export default {}");
const { env: bound, dispose } = await getPlatformProxy({ configPath: join(dir, "wrangler.toml"), persist: false });
const DB = bound.DB;
await db.init(DB);

const cfg = { ...JSON.parse(readFileSync(new URL("../clients/dental-sample.json", import.meta.url))), wa_phone_id: "PID", owner_phone: "35799000000" };
const env = { DB, WA_TOKEN: "t" };
let n = 0;
globalThis.fetch = async () => new Response(JSON.stringify({ messages: [{ id: `wamid.${++n}` }] })); // Meta is mocked
console.log = () => {};

const H = 3600e3;
let k = 0;
const base = Date.UTC(2031, 0, 5, 8);
const mk = (id, startTs, status = "confirmed", phone = "35799111111", client = cfg.id) => ({ id, client, phone, name: "n", service: "cleaning", reason: "", start: startTs, end: startTs + H, status });
async function seed() {
  const i = ++k, oldId = `o${i}`, newId = `n${i}`;
  assert.equal(await db.addBooking(DB, mk(oldId, base + i * 4 * H)), true);
  assert.deepEqual(await db.requestReplacement(DB, mk(newId, base + i * 4 * H + 2 * H, "pending"), oldId), { ok: true });
  return { oldId, newId };
}
const st = async (id) => (await DB.prepare("SELECT status FROM bookings WHERE id=?").bind(id).first())?.status;
const rs = async (id) => (await DB.prepare("SELECT status FROM replacements WHERE new_id=?").bind(id).first())?.status;
const snapshot = async () => JSON.stringify([(await DB.prepare("SELECT id,status FROM bookings ORDER BY id").all()).results, (await DB.prepare("SELECT new_id,status FROM replacements ORDER BY new_id").all()).results]);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("D1 batch is one transaction: an error in a later statement rolls back the earlier ones", async () => {
  await assert.rejects(DB.batch([
    DB.prepare("INSERT INTO corrections (client, question, answer, ts) VALUES ('c','q','a',1)"),
    DB.prepare("INSERT INTO nonexistent_table VALUES (1)"),
  ]));
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM corrections").first()).n, 0);
});

test("request + replacement booking are inserted together or not at all (unique index error rolls the booking back)", async () => {
  const { oldId } = await seed();
  const before = await snapshot();
  const r = await db.requestReplacement(DB, mk("dup1", base + 400 * H, "pending"), oldId);
  assert.deepEqual(r, { ok: false, reason: "open" });
  assert.equal(await snapshot(), before, "no orphan booking");
  // wrong phone / wrong client: refused, nothing inserted
  assert.equal((await db.requestReplacement(DB, mk("x1", base + 410 * H, "pending", "35799999999"), oldId)).ok, false);
  assert.equal((await db.requestReplacement(DB, mk("x2", base + 420 * H, "pending", "35799111111", "other-biz"), oldId)).ok, false);
  assert.equal(await snapshot(), before);
  // concurrent requests for a fresh original: exactly one wins
  const i = ++k, oid = `c${i}`;
  await db.addBooking(DB, mk(oid, base + 600 * H));
  const rr = await Promise.all([1, 2, 3, 4].map((j) => db.requestReplacement(DB, mk(`cr${i}-${j}`, base + (610 + j * 3) * H, "pending"), oid)));
  assert.equal(rr.filter((x) => x.ok).length, 1);
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM bookings WHERE id LIKE ?").bind(`cr${i}-%`).first()).n, 1);
});

test("finalize: success is complete, repeating it is a no-op; every failed condition changes nothing", async () => {
  const a = await seed();
  assert.deepEqual(await db.finalizeReplacement(DB, a.newId), { ok: true });
  assert.deepEqual([await st(a.oldId), await st(a.newId), await rs(a.newId)], ["cancelled", "confirmed", "done"]);
  assert.deepEqual(await db.finalizeReplacement(DB, a.newId), { ok: false, reason: "stale" });
  const cases = {
    "expired": async (s, mark) => { await mark(); return db.finalizeReplacement(DB, s.newId, Date.now() + 25 * H); },
    "original gone": async (s, mark) => { await DB.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").bind(s.oldId).run(); await mark(); return db.finalizeReplacement(DB, s.newId); },
    "replacement not pending": async (s, mark) => { await DB.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").bind(s.newId).run(); await mark(); return db.finalizeReplacement(DB, s.newId); },
    "request closed": async (s, mark) => { await db.claimReplacement(DB, s.newId, "void"); await mark(); return db.finalizeReplacement(DB, s.newId); },
  };
  for (const [name, run] of Object.entries(cases)) {
    const s = await seed();
    let pre;
    const r = await run(s, async () => { pre = await snapshot(); });
    assert.equal(r.ok, false, name);
    assert.equal(await snapshot(), pre, `${name}: finalize changed nothing`);
  }
});

test("RACE: approve / reject / customer-cancel / owner-cancel / expire running together never leave a partial state (60 rounds)", async () => {
  const ops = {
    approve: (s) => brain.confirm(env, cfg, { id: s.newId, client: cfg.id, phone: "35799111111", service: "cleaning", start: 0 }),
    reject: (s) => brain.reject(env, cfg, { id: s.newId, client: cfg.id, phone: "35799111111", service: "cleaning", start: 0 }),
    cancelCustomer: (s) => brain.cancel(env, cfg, { id: s.oldId, client: cfg.id, phone: "35799111111", name: "n", service: "cleaning", start: 0 }, "customer"),
    cancelOwner: (s) => brain.cancel(env, cfg, { id: s.oldId, client: cfg.id, phone: "35799111111", name: "n", service: "cleaning", start: 0 }, "business"),
    expire: async (s) => { await DB.prepare("UPDATE replacements SET expires_at=1 WHERE new_id=? AND status='active'").bind(s.newId).run(); return brain.expireReplacements(env, [cfg]); },
  };
  const names = Object.keys(ops);
  const outcomes = new Set();
  for (let round = 0; round < 60; round++) {
    const s = await seed();
    const pick = names.filter(() => Math.random() < 0.7);
    if (pick.length < 2) pick.push("approve", "cancelCustomer");
    pick.sort(() => Math.random() - 0.5);
    await Promise.all(pick.map((x) => ops[x](s).catch((e) => { throw new Error(`${x} threw: ${e.message}`); })));
    const final = [await st(s.oldId), await st(s.newId), await rs(s.newId)];
    outcomes.add(final.join("/") + "  [" + pick.join(",") + "]".slice(0, 0));
    const [o, nw, r] = final;
    const explicitCancel = pick.includes("cancelCustomer") || pick.includes("cancelOwner"); // someone chose to cancel the original
    assert.notEqual(r, "active", `round ${round}: request left hanging`);
    assert.ok(!(o === "confirmed" && nw === "confirmed"), `round ${round}: both appointments active`);
    assert.ok(!(r === "done") || (o === "cancelled" && nw === "confirmed"), `round ${round}: swap marked done but not complete: ${final}`);
    assert.ok(!(o === "cancelled" && nw === "confirmed") || r === "done", `round ${round}: swap without a done request: ${final}`);
    // the original may disappear without the replacement being confirmed ONLY if somebody explicitly cancelled it
    assert.ok(o === "confirmed" || nw === "confirmed" || explicitCancel, `round ${round} [${pick.join(",")}]: customer lost both without an explicit cancel: ${final}`);
    assert.ok(nw !== "pending", `round ${round}: replacement left pending`);
  }
  assert.ok(new Set([...outcomes].map((x) => x.split("  ")[0])).size >= 2, "the race produced different valid outcomes");
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 7).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-02 local-D1 tests: ${tests.length - failed}/${tests.length} passed\n`);
await dispose();
process.exit(failed ? 1 : 0);
