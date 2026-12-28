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
  assert.deepEqual(await db.finalizeReplacement(DB, cfg.id, a.newId), { ok: true });
  assert.deepEqual([await st(a.oldId), await st(a.newId), await rs(a.newId)], ["cancelled", "confirmed", "done"]);
  assert.deepEqual(await db.finalizeReplacement(DB, cfg.id, a.newId), { ok: false, reason: "stale" });
  const cases = {
    "expired": async (s, mark) => { await mark(); return db.finalizeReplacement(DB, cfg.id, s.newId, Date.now() + 25 * H); },
    "original gone": async (s, mark) => { await DB.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").bind(s.oldId).run(); await mark(); return db.finalizeReplacement(DB, cfg.id, s.newId); },
    "replacement not pending": async (s, mark) => { await DB.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").bind(s.newId).run(); await mark(); return db.finalizeReplacement(DB, cfg.id, s.newId); },
    "request closed": async (s, mark) => { await DB.prepare("UPDATE replacements SET status='void' WHERE new_id=?").bind(s.newId).run(); await mark(); return db.finalizeReplacement(DB, cfg.id, s.newId); },
  };
  for (const [name, run] of Object.entries(cases)) {
    const s = await seed();
    let pre;
    const r = await run(s, async () => { pre = await snapshot(); });
    assert.equal(r.ok, false, name);
    assert.equal(await snapshot(), pre, `${name}: finalize changed nothing`);
  }
});

// DB wrapper: appends a statement that always fails to the next batch (=> the whole batch must roll back), or runs a
// hook right before the next batch (to simulate another request arriving while this one is paused).
const faulty = (inject) => ({ prepare: (q) => DB.prepare(q), batch: async (l) => { if (inject.before) { const f = inject.before; inject.before = null; await f(); } return DB.batch(inject.fail ? [...l, DB.prepare("INSERT INTO nonexistent_table VALUES (1)")] : l); } });

test("NO CHAINS on real D1: a waiting replacement cannot be rescheduled (A -> B -> C refused, nothing left behind)", async () => {
  const { oldId, newId } = await seed();
  const before = await snapshot();
  assert.deepEqual(await db.requestReplacement(DB, mk("chain-c", base + 700 * H, "pending"), newId), { ok: false, reason: "nested" });
  assert.equal(await snapshot(), before);
  // after approval the ex-replacement is an ordinary booking again
  assert.deepEqual(await db.finalizeReplacement(DB, cfg.id, newId), { ok: true });
  assert.deepEqual(await db.requestReplacement(DB, mk("chain-d", base + 710 * H, "pending"), newId), { ok: true });
  void oldId;
});

test("terminal transitions are atomic on real D1: an injected failure rolls everything back, the retry succeeds", async () => {
  const inject = { fail: true };
  const bad = faulty(inject);
  // reject / cancel of the request
  for (const [name, run, expect] of [
    ["reject", (d, s) => db.terminateReplacement(d, cfg.id, s.newId, "void", "rejected"), ["confirmed", "rejected", "void"]],
    ["expire", (d, s) => db.terminateReplacement(d, cfg.id, s.newId, "expired", "expired", { expiredBy: Date.now() + 25 * H }), ["confirmed", "expired", "expired"]],
    ["cancel the request", (d, s) => db.cancelBooking(d, cfg.id, s.newId), ["confirmed", "cancelled", "void"]],
    ["cancel the original (cascade)", (d, s) => db.cancelBooking(d, cfg.id, s.oldId), ["cancelled", "cancelled", "void"]],
  ]) {
    const s = await seed();
    const before = await snapshot();
    await assert.rejects(run(bad, s), /nonexistent_table|D1_ERROR/, name);
    assert.equal(await snapshot(), before, `${name}: failed transaction left nothing behind`);
    assert.ok(await run(DB, s), `${name}: retry`);
    assert.deepEqual([await st(s.oldId), await st(s.newId), await rs(s.newId)], expect, name);
    const again = await run(DB, s);
    assert.ok(!again || again.ok === false || again === false, `${name}: repeating does nothing more`);
  }
});

test("cancel vs create race on real D1, both orders: no request stays active for a cancelled original", async () => {
  // request created after cancel() "decided" but before its transaction: cascaded
  { const i = ++k, oid = `rc${i}`; await db.addBooking(DB, mk(oid, base + (800 + i * 5) * H));
    const inject = { before: async () => { assert.deepEqual(await db.requestReplacement(DB, mk(`late${i}`, base + (801 + i * 5) * H + 24 * H, "pending"), oid), { ok: true }); } };
    const r = await db.cancelBooking(faulty(inject), cfg.id, oid);
    assert.equal(r.ok, true); assert.equal(r.cascaded, true);
    assert.deepEqual([await st(oid), await st(`late${i}`), await rs(`late${i}`)], ["cancelled", "cancelled", "void"]); }
  // cancel first, request later: refused, no orphan
  { const i = ++k, oid = `rd${i}`; await db.addBooking(DB, mk(oid, base + (900 + i * 5) * H));
    await db.cancelBooking(DB, cfg.id, oid);
    const before = await snapshot();
    assert.equal((await db.requestReplacement(DB, mk(`late${i}`, base + (901 + i * 5) * H + 24 * H, "pending"), oid)).ok, false);
    assert.equal(await snapshot(), before); }
  // genuinely concurrent, both call orders, repeated
  for (let round = 0; round < 20; round++) {
    const i = ++k, oid = `re${i}`; await db.addBooking(DB, mk(oid, base + (1000 + i * 5) * H));
    const ops = [() => db.cancelBooking(DB, cfg.id, oid), () => db.requestReplacement(DB, mk(`re-n${i}`, base + (1001 + i * 5) * H + 24 * H, "pending"), oid)];
    await Promise.all((round % 2 ? ops.reverse() : ops).map((o) => o()));
    assert.equal(await st(oid), "cancelled");
    assert.notEqual(await rs(`re-n${i}`), "active", `round ${round}: request left active`);
    assert.notEqual(await st(`re-n${i}`), "pending", `round ${round}: orphan pending booking`);
  }
});

const foreign = (id, startTs, status = "pending") => DB.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,gcal_id,created) VALUES (?,?,?,?,?,?,?,?,?,NULL,?)").bind(id, "other-biz", "35799555555", "Ξένος", "cleaning", "", startTs, startTs + H, status, Date.now()).run();

test("CROSS-TENANT collision on real D1: first INSERT with 0 changes + foreign pending booking => no request, nothing of theirs changes", async () => {
  for (const overlap of [false, true]) {
    const i = ++k, oid = `xo${i}`, fid = `xf${i}`;
    await db.addBooking(DB, mk(oid, base + (1500 + i * 8) * H));
    await foreign(fid, base + (1501 + i * 8) * H + (overlap ? 0 : 48 * H));
    const before = await snapshot();
    const nb = mk(fid, base + (1501 + i * 8) * H + (overlap ? 0 : 72 * H), "pending");
    assert.equal((await db.requestReplacement(DB, nb, oid)).ok, false);
    assert.equal(await snapshot(), before, "nothing created, nothing changed");
    assert.equal(await db.terminateReplacement(DB, cfg.id, fid, "expired", "expired", { expiredBy: Date.now() + 1e13 }), false);
    assert.deepEqual(await db.finalizeReplacement(DB, cfg.id, fid), { ok: false, reason: "stale" });
    assert.equal((await db.cancelBooking(DB, cfg.id, fid)).ok, false);
    assert.equal((await db.rejectBooking(DB, cfg.id, fid)).ok, false);
    assert.equal(await st(fid), "pending");
    assert.equal(await db.getBookingOf(DB, cfg.id, fid), null);
  }
  // a corrupted request row pointing at the foreign booking cannot move it either
  const i = ++k, oid = `xp${i}`, fid = `xq${i}`;
  await db.addBooking(DB, mk(oid, base + (2500 + i * 8) * H)); await foreign(fid, base + (2501 + i * 8) * H);
  await DB.prepare("INSERT INTO replacements (new_id,old_id,client,phone,status,ts,expires_at) VALUES (?,?,?,?,'active',1,2)").bind(fid, oid, cfg.id, "35799111111").run();
  assert.equal(await db.terminateReplacement(DB, cfg.id, fid, "expired", "expired", { expiredBy: Date.now() }), false);
  assert.equal((await db.finalizeReplacement(DB, cfg.id, fid, 0)).ok, false);
  assert.equal(await st(fid), "pending", "foreign booking untouched");
});

test("reject of a pending original cascades atomically on real D1; rollback, retry and both race orders", async () => {
  const mkPending = async (tag) => { const i = ++k, oid = `ro${tag}${i}`; await db.addBooking(DB, mk(oid, base + (3000 + i * 8) * H, "pending")); return oid; };
  // plain cascade + rollback + retry
  { const oid = await mkPending("a"); const nid = `rn${k}`;
    assert.deepEqual(await db.requestReplacement(DB, mk(nid, base + (3003 + k * 8) * H, "pending"), oid), { ok: true });
    const before = await snapshot();
    await assert.rejects(db.rejectBooking(faulty({ fail: true }), cfg.id, oid), /nonexistent_table|D1_ERROR/);
    assert.equal(await snapshot(), before);
    assert.deepEqual(await db.rejectBooking(DB, cfg.id, oid), { ok: true, cascaded: true });
    assert.deepEqual([await st(oid), await st(nid), await rs(nid)], ["rejected", "cancelled", "void"]);
    assert.equal((await db.rejectBooking(DB, cfg.id, oid)).ok, false, "repeat is a no-op"); }
  // request arrives between decision and transaction
  { const oid = await mkPending("b"); const nid = `late${k}`;
    const inject = { before: async () => { assert.equal((await db.requestReplacement(DB, mk(nid, base + (3003 + k * 8) * H, "pending"), oid)).ok, true); } };
    assert.equal((await db.rejectBooking(faulty(inject), cfg.id, oid)).cascaded, true);
    assert.deepEqual([await st(oid), await st(nid), await rs(nid)], ["rejected", "cancelled", "void"]); }
  // reject first, request later
  { const oid = await mkPending("c"); await db.rejectBooking(DB, cfg.id, oid);
    const before = await snapshot();
    assert.equal((await db.requestReplacement(DB, mk(`z${k}`, base + (3003 + k * 8) * H, "pending"), oid)).ok, false);
    assert.equal(await snapshot(), before); }
  // genuinely concurrent, both call orders
  for (let round = 0; round < 20; round++) {
    const oid = await mkPending("d"); const nid = `rr${k}`;
    const ops = [() => db.rejectBooking(DB, cfg.id, oid), () => db.requestReplacement(DB, mk(nid, base + (3003 + k * 8) * H, "pending"), oid)];
    await Promise.all((round % 2 ? ops.reverse() : ops).map((o) => o()));
    assert.equal(await st(oid), "rejected");
    assert.notEqual(await rs(nid), "active", `round ${round}`);
    assert.notEqual(await st(nid), "pending", `round ${round}`);
  }
});

test("final P0-02 fix on real D1: changes() gates the 2nd INSERT; a pre-existing identical booking is never attached", async () => {
  const i = ++k, oid = `fo${i}`, ts = Date.now(), start = base + (4000 + i * 8) * H;
  await db.addBooking(DB, mk(oid, base + (3990 + i * 8) * H));
  const twin = mk(`twin${i}`, start, "pending");
  await DB.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,gcal_id,created) VALUES (?,?,?,?,?,?,?,?,'pending',NULL,?)")
    .bind(twin.id, twin.client, twin.phone, twin.name, twin.service, twin.reason, twin.start, twin.end, ts).run();
  const before = await snapshot();
  assert.equal((await db.requestReplacement(DB, twin, oid, ts)).ok, false);
  assert.equal(await snapshot(), before, "nothing attached or changed");
  // direct proof of the SQL feature on D1: changes() is 0 after a statement that wrote nothing, 1 after one that wrote
  const r = await DB.batch([
    DB.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,created) SELECT 'chg-x','c','p','n','s','',1,2,'pending',1 WHERE 1=0"),
    DB.prepare("SELECT changes() AS c"),
    DB.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,created) VALUES ('chg-y','c','p','n','s','',3,4,'cancelled',1)"),
    DB.prepare("SELECT changes() AS c"),
  ]);
  assert.equal(r[1].results[0].c, 0); assert.equal(r[3].results[0].c, 1);
  // a normal request with the same ts works
  assert.deepEqual(await db.requestReplacement(DB, mk(`ok${i}`, start + 72 * H, "pending"), oid, ts), { ok: true });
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
