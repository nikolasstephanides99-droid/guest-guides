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

const pst = async (id) => (await DB.prepare("SELECT status FROM proposals WHERE id=?").bind(id).first())?.status;
const newProposal = async (type, startTs, phone = "35799111111", originalId = null) =>
  db.createProposal(DB, { client: cfg.id, phone, type, service: "cleaning", name: "Μαρία Π.", start: startTs, end: startTs + H, original_id: originalId });
const bookingFor = (id, startTs, phone = "35799111111", status = "pending") => ({ ...mk(id, startTs, status, phone), name: "Μαρία Π." });

test("P0-01 on real D1: consuming a proposal and creating the booking is one transaction (fault => both rolled back, retry works, single use, expiry, field match)", async () => {
  const i = ++k, start = base + (5000 + i * 8) * H, ph = `3579977${String(i).padStart(4, "0")}`;
  const pid = await newProposal("book", start, ph);
  const b = bookingFor(`pb${i}`, start, ph);
  const before = await snapshot();
  const prop0 = JSON.stringify((await DB.prepare("SELECT * FROM proposals WHERE id=?").bind(pid).first()));
  // a failure after the booking insert rolls the booking back, the proposal stays open
  const bad = { prepare: (q) => DB.prepare(q), batch: (l) => DB.batch([...l, DB.prepare("INSERT INTO nonexistent_table VALUES (1)")]) };
  await assert.rejects(db.consumeBookProposal(bad, pid, b), /nonexistent_table|D1_ERROR/);
  assert.equal(await snapshot(), before, "no booking left behind");
  assert.equal(JSON.stringify(await DB.prepare("SELECT * FROM proposals WHERE id=?").bind(pid).first()), prop0, "proposal untouched (still open)");
  // different fields than the proposal => refused (the booking must be exactly what the customer was shown)
  assert.equal((await db.consumeBookProposal(DB, pid, { ...b, start: start + H, end: start + 2 * H })).ok, false);
  assert.equal((await db.consumeBookProposal(DB, pid, { ...b, name: "Άλλο Όνομα" })).ok, false);
  assert.equal((await db.consumeBookProposal(DB, pid, { ...b, client: "other-biz" })).ok, false);
  assert.equal((await db.consumeBookProposal(DB, pid, { ...b, phone: "35799000999" })).ok, false);
  assert.equal(await snapshot(), before);
  // expired proposal: refused
  assert.equal((await db.consumeBookProposal(DB, pid, b, Date.now() + 16 * 60e3)).ok, false);
  assert.equal(await snapshot(), before);
  // success: booking + consumed together; a second press / replay does nothing more
  assert.deepEqual(await db.consumeBookProposal(DB, pid, b), { ok: true });
  assert.deepEqual([await st(b.id), await pst(pid)], ["pending", "consumed"]);
  assert.equal((await db.consumeBookProposal(DB, pid, { ...b, id: `pb${i}-2` })).ok, false, "single use");
  assert.equal(await st(`pb${i}-2`), undefined);
});

test("P0-01 on real D1: concurrent consume of one proposal => one booking; two proposals for one slot => one booking, the loser's proposal stays open for the caller to cancel", async () => {
  const i = ++k, start = base + (6000 + i * 8) * H;
  const pid = await newProposal("book", start, `3579966${String(i).padStart(4, "0")}`);
  const mkb = (n) => bookingFor(`cc${i}-${n}`, start, `3579966${String(i).padStart(4, "0")}`);
  const rs = await Promise.all([1, 2, 3, 4].map((n) => db.consumeBookProposal(DB, pid, mkb(n))));
  assert.equal(rs.filter((r) => r.ok).length, 1);
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM bookings WHERE id LIKE ?").bind(`cc${i}-%`).first()).n, 1);
  // two customers, same slot
  const s2 = base + (7000 + i * 8) * H, pa = "35799551111", pb = "35799552222";
  const p1 = await newProposal("book", s2, pa), p2 = await newProposal("book", s2, pb);
  const r2 = await Promise.all([db.consumeBookProposal(DB, p1, bookingFor(`sa${i}`, s2, pa)), db.consumeBookProposal(DB, p2, bookingFor(`sb${i}`, s2, pb))]);
  assert.equal(r2.filter((r) => r.ok).length, 1, "the slot is given once");
  const loserP = r2[0].ok ? p2 : p1;
  assert.equal(await pst(loserP), "open", "nothing was consumed for the loser");
  assert.equal(await db.closeProposal(DB, cfg.id, r2[0].ok ? pb : pa, loserP, "cancelled"), true);
});

test("P0-01 on real D1: createProposal replaces the older open proposal atomically; one open per customer is a DB constraint; wrong tenant/phone sees nothing", async () => {
  const i = ++k, ph = `3579944${String(i).padStart(4, "0")}`, start = base + (8000 + i * 8) * H;
  const a = await newProposal("book", start, ph), b2 = await newProposal("book", start + 2 * H, ph);
  assert.deepEqual([await pst(a), await pst(b2)], ["cancelled", "open"]);
  await assert.rejects(DB.prepare("INSERT INTO proposals (id,client,phone,type,service,name,start,end,original_id,status,ts,expires_at) VALUES ('dupopen',?,?,'book','cleaning','Μαρία',1,2,NULL,'open',1,2)").bind(cfg.id, ph).run(), /UNIQUE|constraint|D1_ERROR/);
  assert.equal(await db.getProposal(DB, cfg.id, "35799000000", b2), null, "other phone");
  assert.equal(await db.getProposal(DB, "other-biz", ph, b2), null, "other tenant");
  assert.equal(await db.closeProposal(DB, cfg.id, "35799000000", b2, "cancelled"), false);
  assert.equal(await pst(b2), "open");
  // 40 concurrent creations for one customer: exactly one stays open
  await Promise.all(Array.from({ length: 12 }, (_, n) => newProposal("book", start + (4 + n) * H, ph)));
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM proposals WHERE phone=? AND status='open'").bind(ph).first()).n, 1);
});

test("P0-01 + P0-02 on real D1: a reschedule proposal is consumed together with the replacement booking and its request (fault => nothing; slot taken => proposal untouched)", async () => {
  const i = ++k, ph = `3579933${String(i).padStart(4, "0")}`, o = `po${i}`, s0 = base + (9000 + i * 12) * H, s1 = s0 + 5 * H;
  await db.addBooking(DB, bookingFor(o, s0, ph, "confirmed"));
  const pid = await newProposal("reschedule", s1, ph, o);
  const nb = bookingFor(`pn${i}`, s1, ph);
  const before = await snapshot();
  const bad = { prepare: (q) => DB.prepare(q), batch: (l) => DB.batch([...l, DB.prepare("INSERT INTO nonexistent_table VALUES (1)")]) };
  await assert.rejects(db.requestReplacement(bad, nb, o, Date.now(), pid), /nonexistent_table|D1_ERROR/);
  assert.equal(await snapshot(), before); assert.equal(await pst(pid), "open");
  // someone else takes the slot first: nothing is created, nothing consumed
  await db.addBooking(DB, bookingFor(`taker${i}`, s1, "35799000777", "confirmed"));
  const mid = await snapshot();
  assert.equal((await db.requestReplacement(DB, nb, o, Date.now(), pid)).ok, false);
  assert.equal(await snapshot(), mid); assert.equal(await pst(pid), "open");
  await DB.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").bind(`taker${i}`).run();
  // a proposal for ANOTHER original / another slot cannot be used
  assert.equal((await db.requestReplacement(DB, { ...nb, start: s1 + H, end: s1 + 2 * H }, o, Date.now(), pid)).ok, false);
  assert.equal((await db.requestReplacement(DB, nb, `other-orig${i}`, Date.now(), pid)).ok, false);
  assert.deepEqual(await db.requestReplacement(DB, nb, o, Date.now(), pid), { ok: true });
  assert.deepEqual([await st(o), await st(nb.id), await rs(nb.id), await pst(pid)], ["confirmed", "pending", "active", "consumed"]);
  assert.equal((await db.requestReplacement(DB, { ...nb, id: `pn${i}-b` }, o, Date.now(), pid)).ok, false, "single use");
});

test("AUTO reschedule on real D1: request + consume + swap are ONE transaction (fault at any statement => nothing changes; success => swapped; concurrent => one swap)", async () => {
  const setup = async () => {
    const i = ++k, ph = `3579922${String(i).padStart(4, "0")}`, o = `ao${i}`, s0 = base + (10000 + i * 16) * H, s1 = s0 + 6 * H;
    await db.addBooking(DB, bookingFor(o, s0, ph, "confirmed"));
    const pid = await newProposal("reschedule", s1, ph, o);
    return { i, ph, o, pid, nb: bookingFor(`an${i}`, s1, ph) };
  };
  // fault injected after each statement position of the combined batch
  for (let pos = 0; pos < 6; pos++) {
    const s = await setup(); const before = await snapshot();
    const bad = { prepare: (q) => DB.prepare(q), batch: (l) => DB.batch([...l.slice(0, pos + 1), DB.prepare("INSERT INTO nonexistent_table VALUES (1)"), ...l.slice(pos + 1)]) };
    await assert.rejects(db.requestReplacement(bad, s.nb, s.o, Date.now(), s.pid, { auto: true }), /nonexistent_table|D1_ERROR/);
    assert.equal(await snapshot(), before, `fault after statement ${pos}: nothing changed`);
    assert.equal(await pst(s.pid), "open"); assert.equal(await st(s.o), "confirmed"); assert.equal(await st(s.nb.id), undefined);
    assert.deepEqual(await db.requestReplacement(DB, s.nb, s.o, Date.now(), s.pid, { auto: true }), { ok: true, swapped: true }, "retry works");
    assert.deepEqual([await st(s.o), await st(s.nb.id), await rs(s.nb.id), await pst(s.pid)], ["cancelled", "confirmed", "done", "consumed"]);
  }
  // concurrent presses: one swap
  const s = await setup();
  const rsx = await Promise.all([1, 2, 3].map((n) => db.requestReplacement(DB, { ...s.nb, id: `${s.nb.id}-${n}` }, s.o, Date.now(), s.pid, { auto: true })));
  assert.equal(rsx.filter((r) => r.ok).length, 1);
  assert.equal((await DB.prepare("SELECT COUNT(*) n FROM bookings WHERE id LIKE ? AND status='confirmed'").bind(`${s.nb.id}-%`).first()).n, 1);
  assert.equal(await st(s.o), "cancelled");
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

test("CUSTOMER CANCEL on real D1: booking + cascade + proposal consumed in ONE transaction; wrong phone / tenant / replay / expiry / fault change nothing", async () => {
  const i = ++k, ph = `3579944${String(i).padStart(4, "0")}`, other = ph.slice(0, -1) + "9", s0 = base + (9500 + i * 12) * H;
  const o = `co${i}`, nn = `cn${i}`; await db.addBooking(DB, bookingFor(o, s0, ph, "confirmed"));
  assert.deepEqual(await db.requestReplacement(DB, bookingFor(nn, s0 + 5 * H, ph), o), { ok: true });
  const mkp = async () => { const id = await newProposal("cancel", s0, ph, o); return id; };
  let pid = await mkp(); const before = await snapshot();
  assert.equal((await db.cancelBooking(DB, cfg.id, o, { proposalId: pid, phone: other })).ok, false);
  assert.equal((await db.cancelBooking(DB, "clinic-b", o, { proposalId: pid, phone: ph })).ok, false);
  assert.equal(await snapshot(), before); assert.equal(await pst(pid), "open");
  const bad = { prepare: (q) => DB.prepare(q), batch: (l) => DB.batch([...l, DB.prepare("INSERT INTO nonexistent_table VALUES (1)")]) };
  await assert.rejects(db.cancelBooking(bad, cfg.id, o, { proposalId: pid, phone: ph }), /nonexistent_table|D1_ERROR/);
  assert.equal(await snapshot(), before, "fault => nothing changed"); assert.equal(await pst(pid), "open");
  await DB.prepare("UPDATE proposals SET expires_at=? WHERE id=?").bind(Date.now() - 1, pid).run();
  assert.equal((await db.cancelBooking(DB, cfg.id, o, { proposalId: pid, phone: ph })).ok, false); assert.equal(await st(o), "confirmed");
  pid = await mkp(); // (the first proposal was cancelled by the new one: one open per customer)
  const r = await db.cancelBooking(DB, cfg.id, o, { proposalId: pid, phone: ph });
  assert.deepEqual([r.ok, r.cascaded], [true, true]); assert.deepEqual([await st(o), await st(nn), await rs(nn), await pst(pid)], ["cancelled", "cancelled", "void", "consumed"]);
  assert.equal((await db.cancelBooking(DB, cfg.id, o, { proposalId: pid, phone: ph })).ok, false, "replay");
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 7).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-02 local-D1 tests: ${tests.length - failed}/${tests.length} passed\n`);
await dispose();
process.exit(failed ? 1 : 0);
