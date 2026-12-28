// P0-02 safe rescheduling tests (offline: fake D1 on node:sqlite, fake Meta, fake Google, fake AI). Run: npm test
import { readFileSync } from "node:fs";
import { createHmac, generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import * as brain from "../src/brain.js";
import * as db from "../src/db.js";
import * as auth from "../src/auth.js";
import * as gcal from "../src/gcal.js";
import { tsToLocal } from "../src/slots.js";
import { parseWebhook, parseStatuses, verifySignature } from "../src/wa.js";
import { business, admin } from "../src/pages.js";
import worker from "../src/index.js";
import { makeDB } from "./fakes.mjs";

const SECRETS = ["admin-secret-XYZ", "sess-secret-XYZ", "WATOK_SECRET_XYZ", "app-secret-XYZ"];
const BASE = JSON.parse(readFileSync(new URL("../clients/dental-sample.json", import.meta.url)));
const OWNER = "35799000000";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = JSON.stringify({ client_email: "bot@test.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });

// ---- fake network: Meta (WhatsApp) and Google ----
const net = {};
const resetNet = () => Object.assign(net, { sent: [], n: 0, wa: null, google: null, calls: [] });
globalThis.fetch = async (url, opt = {}) => {
  url = String(url);
  if (url.includes("graph.facebook.com")) {
    const body = JSON.parse(opt.body);
    net.sent.push(body);
    const forced = net.wa ? await net.wa(body) : null;
    if (forced === "throw") throw new TypeError("network down");
    return forced || new Response(JSON.stringify({ messages: [{ id: `wamid.${++net.n}` }] }));
  }
  if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "gtoken", expires_in: 3600 });
  if (url.includes("googleapis.com/calendar")) { net.calls.push({ url, method: opt.method, body: opt.body ? JSON.parse(opt.body) : null }); return net.google(url, opt); }
  throw new Error("unexpected fetch " + url);
};
const waFail = (code, status = 400) => new Response(JSON.stringify({ error: { code, message: "x" } }), { status });
const toOwnerFails = (n) => (m) => (m.to === OWNER ? waFail(n) : null);

// ---- no secret may ever reach a log line ----
const logs = [];
console.log = (...a) => logs.push(a.map(String).join(" "));

// ---- fixture ----
function fresh(over = {}, cfgOver = {}) {
  resetNet();
  const { DB, sqlite } = makeDB();
  for (const s of db.SCHEMA) sqlite.exec(s);
  const ai = { calls: 0, next: null, last: null, err: null };
  const env = {
    DB, ADMIN_KEY: SECRETS[0], SESSION_SECRET: SECRETS[1], WA_TOKEN: SECRETS[2], WA_APP_SECRET: SECRETS[3], WA_VERIFY_TOKEN: "vt", WA_PHONE_ID: "PID", AI_MODEL: "m",
    AI: { run: async (_m, { messages }) => { ai.calls++; ai.last = messages; if (ai.err) throw ai.err; return { response: typeof ai.next === "function" ? ai.next(messages) : ai.next }; } },
    ...over,
  };
  const cfg = { ...BASE, wa_phone_id: "PID", owner_phone: OWNER, ...cfgOver };
  return { env, cfg, ai, sqlite, DB };
}
const wh = (from, text, id, extra = {}) => parseWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "PID" }, messages: [{ from, id, type: "text", text: { body: text }, ...extra }] } }] }] })[0];
const whType = (from, type, id) => parseWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "PID" }, messages: [{ from, id, type, [type]: {} }] } }] }] })[0];
const btn = (from, id, button) => parseWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "PID" }, messages: [{ from, id, type: "interactive", interactive: { button_reply: { id: button, title: "ok" } } }] } }] }] })[0];
const J = (o) => JSON.stringify({ lang: "el", reply: "ok", action: "none", ...o });
const slotAt = async (env, cfg, i = 0, min = 60) => tsToLocal((await brain.availability(env, cfg, min))[i], cfg.timezone);
const active = (sqlite, client = "dental-sample") => sqlite.prepare(`SELECT * FROM bookings WHERE client=? AND status IN ('pending','confirmed')`).all(client);
const textsTo = (to) => net.sent.filter((m) => m.to === to).map((m) => m.text?.body || m.interactive?.body?.text || "");
const cookieOf = (cfg, token) => `vb_${cfg.id.replace(/\W/g, "_")}=${token}`;
const bizReq = (cfg, token, path = "", init = {}) => new Request(`https://bot/b/${cfg.id}${path}`, { ...init, headers: { cookie: token ? cookieOf(cfg, token) : "", ...(init.headers || {}) } });
const bizSession = (env, cfg) => auth.issue(env, auth.bizScope(cfg.id, "session"), 600);
const sign = (raw, secret = SECRETS[3]) => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");


let seq = 0;
const nextId = () => "p2-" + ++seq;
const PH = "35799111111", PH2 = "35799222222";
const rows = (sqlite, q, ...a) => sqlite.prepare(q).all(...a);
const bk = (sqlite, id) => sqlite.prepare("SELECT * FROM bookings WHERE id=?").get(id);
const rep = (sqlite, newId) => sqlite.prepare("SELECT * FROM replacements WHERE new_id=?").get(newId);


// P0-01: a booking / reschedule proposal is confirmed by the customer's Yes button. Older P0-02 scenarios use this
// wrapper: it sends the message, then presses Yes on the proposal that message opened (a genuine button reply).
async function custYes(env, cfg, msg, origin) {
  await brain.onCustomer(env, cfg, msg, origin);
  if (msg.button) return;
  const p = await env.DB.prepare("SELECT id FROM proposals WHERE client=? AND phone=? AND status='open'").bind(cfg.id, msg.from).first();
  if (p) await brain.onCustomer(env, cfg, parseWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: cfg.wa_phone_id || "PID" }, messages: [{ from: msg.from, id: "yes-" + nextId(), type: "interactive", interactive: { button_reply: { id: "cf:" + p.id, title: "Yes" } } }] } }] }] })[0], origin);
}
// Creates a CONFIRMED booking through the real flow (customer asks, owner approves; in auto mode it is confirmed at once).
async function bookConfirmed(f, phone = PH, slotIdx = 0, minutes = 60) {
  const { env, cfg, ai, sqlite } = f;
  const before = new Set(rows(sqlite, "SELECT id FROM bookings").map((r) => r.id));
  ai.next = J({ action: "book", slot: await slotAt(env, cfg, slotIdx, minutes), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(phone, "κλείσε", nextId()), "https://bot");
  const b = rows(sqlite, "SELECT * FROM bookings").find((r) => !before.has(r.id));
  if (b.status === "pending") await brain.onOwner(env, cfg, btn(OWNER, nextId(), `ok:${b.id}`), "https://bot");
  assert.equal(bk(sqlite, b.id).status, "confirmed");
  return b.id;
}
async function askReschedule(f, oldId, slotIdx, phone = PH, minutes = 60) {
  const { env, cfg, ai, sqlite } = f;
  const before = new Set(rows(sqlite, "SELECT id FROM bookings").map((r) => r.id));
  ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, cfg, slotIdx, minutes), service: "cleaning", name: "Μαρία", reply: "Εντάξει." });
  await custYes(env, cfg, wh(phone, "αλλαγή ώρας", nextId()), "https://bot");
  return rows(sqlite, "SELECT * FROM bookings").find((r) => !before.has(r.id))?.id;
}
const owner = (f, act, id) => brain.onOwner(f.env, f.cfg, btn(OWNER, nextId(), `${act}:${id}`), "https://bot");
const lastTo = (to) => textsTo(to).at(-1) || "";

// Calendar double: busy time is derived from the events that exist; creation/deletion can be made to fail.
const withCalendar = (cfgOver = {}) => {
  const f = fresh({ GOOGLE_SA_JSON: SA }, { gcal_id: "cal@x", ...cfgOver });
  f.events = new Map();
  f.mode = { create: "ok", del: "ok", list: "ok" };
  net.google = async (url, opt) => {
    if (url.includes("/freeBusy")) return Response.json({ calendars: { "cal@x": { busy: [...f.events.values()].map((e) => ({ start: e.start.dateTime, end: e.end.dateTime })) } } });
    if (opt.method === "GET" && url.includes("/events?")) {
      if (f.mode.list === "fail") return new Response("{}", { status: 500 });
      const items = [...f.events.entries()].map(([id, e]) => ({ id, status: "confirmed", start: e.start, end: e.end }));
      return Response.json(f.mode.list === "paged" ? { items, nextPageToken: "more" } : { items });
    }
    if (opt.method === "POST") {
      if (f.mode.create === "fail") return new Response('{"error":{"message":"boom"}}', { status: 500 });
      const body = JSON.parse(opt.body);
      if (f.events.has(body.id)) return new Response("{}", { status: 409 });
      f.events.set(body.id, body);
      return Response.json({ id: body.id });
    }
    if (opt.method === "DELETE") {
      if (f.mode.del === "fail") return new Response("{}", { status: 500 });
      const id = decodeURIComponent(url.split("/").pop());
      return f.events.delete(id) ? new Response(null, { status: 204 }) : new Response("{}", { status: 404 });
    }
    return Response.json({});
  };
  return f;
};

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
let failed = 0;

test("replacement APPROVED: the original is kept until approval, then swapped in one step", async () => {
  const f = fresh(); const { sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  assert.ok(newId);
  assert.equal(bk(sqlite, oldId).status, "confirmed", "original untouched while the request waits");
  assert.equal(bk(sqlite, newId).status, "pending");
  assert.equal(rep(sqlite, newId).status, "active");
  assert.match(lastTo("35799111111"), /αίτημα αλλαγής|change request|запрос на перенос/i);
  assert.ok(textsTo(OWNER).some((t) => /ΑΛΛΑΓΗΣ/.test(t)), "owner is told it is a CHANGE");
  await owner(f, "ok", newId);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, newId).status, "confirmed");
  assert.equal(rep(sqlite, newId).status, "done");
  assert.match(lastTo(PH), /άλλαξε/);
  assert.equal(active(sqlite).length, 1);
});

test("replacement REJECTED: the original stays, the customer is told so", async () => {
  const f = fresh(); const { sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  await owner(f, "no", newId);
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.equal(bk(sqlite, newId).status, "rejected");
  assert.equal(rep(sqlite, newId).status, "void");
  assert.match(lastTo(PH), /ΠΑΡΑΜΕΝΕΙ/);
  assert.equal(active(sqlite).length, 1);
  await owner(f, "ok", newId); // a late approval of the rejected request does nothing
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.equal(bk(sqlite, newId).status, "rejected");
  assert.match(lastTo(OWNER), /ήδη διεκπεραιωθεί/);
});

test("replacement EXPIRED: after 24h it is closed, the original stays, a late approval is refused", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  await brain.expireReplacements(env, [cfg]);
  assert.equal(rep(sqlite, newId).status, "active", "not expired yet");
  sqlite.prepare("UPDATE replacements SET expires_at=? WHERE new_id=?").run(Date.now() - 1000, newId);
  await brain.expireReplacements(env, [cfg]);
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.equal(bk(sqlite, newId).status, "expired");
  assert.equal(rep(sqlite, newId).status, "expired");
  assert.match(lastTo(PH), /ΠΑΡΑΜΕΝΕΙ/);
  await owner(f, "ok", newId);
  assert.equal(bk(sqlite, oldId).status, "confirmed", "stale confirmation must not cancel the original");
  assert.equal(bk(sqlite, newId).status, "expired");
  const again = await brain.expireReplacements(env, [cfg]); // idempotent
  assert.equal(textsTo(PH).filter((t) => /δεν επιβεβαιώθηκε εγκαίρως/.test(t)).length, 1);
  void again;
});

test("customer EXPLICITLY cancels the original: the waiting replacement is cancelled too, approval is then refused", async () => {
  const f = fresh(); const { sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  f.ai.next = J({ action: "cancel", booking_id: oldId, reply: "Ακυρώθηκε." });
  await custYes(f.env, f.cfg, wh(PH, "ακύρωση του αρχικού", nextId()), "https://bot");
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, newId).status, "cancelled");
  assert.equal(rep(sqlite, newId).status, "void");
  assert.equal(active(sqlite).length, 0);
  await owner(f, "ok", newId);
  assert.equal(bk(sqlite, newId).status, "cancelled", "late approval must not resurrect it");
});

test("customer cancels the REPLACEMENT request itself: the original is untouched", async () => {
  const f = fresh(); const { sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  f.ai.next = J({ action: "cancel", booking_id: newId, reply: "Ακυρώθηκε." });
  await custYes(f.env, f.cfg, wh(PH, "ακύρωση της αλλαγής", nextId()), "https://bot");
  assert.equal(bk(sqlite, newId).status, "cancelled");
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.equal(rep(sqlite, newId).status, "void");
});

test("CONCURRENT replacement requests: at most one active request per original, the other customer message is told so", async () => {
  const f = fresh(); const { env, cfg, ai, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const slotA = await slotAt(env, cfg, 6), slotB = await slotAt(env, cfg, 8);
  let n = 0; // the two messages ask for two DIFFERENT slots (adjacent, not overlapping)
  ai.next = () => J({ action: "reschedule", booking_id: oldId, slot: n++ === 0 ? slotA : slotB, service: "cleaning", name: "Μαρία", reply: "Εντάξει." });
  const openId = () => rows(sqlite, "SELECT id FROM proposals WHERE status='open'")[0]?.id;
  await brain.onCustomer(env, cfg, wh(PH, "A-MSG αλλαγή", nextId()), "https://bot");
  const first = openId();
  await brain.onCustomer(env, cfg, wh(PH, "B-MSG αλλαγή", nextId()), "https://bot"); // newer proposal replaces the older one
  assert.notEqual(openId(), first);
  assert.equal(rows(sqlite, "SELECT status FROM proposals WHERE id=?", first)[0].status, "cancelled");
  await brain.onCustomer(env, cfg, btn(PH, nextId(), `cf:${first}`), "https://bot"); // the stale button does nothing
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
  await brain.onCustomer(env, cfg, btn(PH, nextId(), `cf:${openId()}`), "https://bot");
  assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE old_id=? AND status='active'", oldId).length, 1);
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE status='pending'").length, 1, "no orphan pending replacement");
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, cfg, 10), service: "cleaning", name: "Μαρία" });
  await brain.onCustomer(env, cfg, wh(PH, "C-MSG αλλαγή", nextId()), "https://bot");
  assert.ok(textsTo(PH).some((t) => /ήδη αίτημα αλλαγής/.test(t)));
  // database-level race: two simultaneous requests for the same original -> exactly one wins, no orphan booking
  const rid = await bookConfirmed(f, PH2, 20);
  const mk2 = (id, startTs) => ({ id, client: cfg.id, phone: PH2, name: "n", service: "cleaning", reason: "", start: startTs, end: startTs + 3600e3, status: "pending" });
  const t0 = (await brain.availability(env, cfg, 60))[2];
  const [r1, r2] = await Promise.all([db.requestReplacement(env.DB, mk2("r1", t0), rid), db.requestReplacement(env.DB, mk2("r2", t0 + 7200e3), rid)]);
  assert.equal([r1, r2].filter((x) => x.ok).length, 1);
  assert.equal([r1, r2].find((x) => !x.ok).reason, "open");
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE id IN ('r1','r2')").length, 1, "the loser left no orphan booking");
  // database-level: the unique index refuses a second active request
  const mk = (id, startTs) => ({ id, client: cfg.id, phone: PH, name: "n", service: "cleaning", reason: "", start: startTs, end: startTs + 3600e3, status: "pending" });
  const rowsBefore = rows(sqlite, "SELECT * FROM bookings").length;
  const second = await db.requestReplacement(env.DB, mk("zz", Date.now() + 9 * 864e5), oldId);
  assert.deepEqual(second, { ok: false, reason: "open" });
  assert.equal(rows(sqlite, "SELECT * FROM bookings").length, rowsBefore, "the rejected request left no orphan booking (rolled back)");
});

test("CONCURRENT cancellation and confirmation: never ends with the customer losing both appointments by accident", async () => {
  for (const order of ["cancel-first", "confirm-first"]) {
    const f = fresh(); const { env, cfg, sqlite } = f;
    const oldId = await bookConfirmed(f);
    const newId = await askReschedule(f, oldId, 6);
    const doCancel = () => brain.cancel(env, cfg, bk(sqlite, oldId), "customer");
    const doConfirm = () => brain.confirm(env, cfg, bk(sqlite, newId));
    const [a, b] = await Promise.all(order === "cancel-first" ? [doCancel(), doConfirm()] : [doConfirm(), doCancel()].reverse());
    const o = bk(sqlite, oldId).status, n = bk(sqlite, newId).status;
    const ok = (o === "cancelled" && n === "cancelled") /* customer's explicit cancel won */ || (o === "cancelled" && n === "confirmed") /* swap won */;
    assert.ok(ok, `${order}: inconsistent final state old=${o} new=${n}`);
    assert.notEqual(`${o}/${n}`, "cancelled/pending");
    assert.notEqual(`${o}/${n}`, "cancelled/rejected");
    assert.equal(rep(sqlite, newId).status === "active", false);
    assert.ok(active(sqlite).length <= 1);
    void a; void b;
  }
  // and the owner rejecting while the customer cancels the original: never both gone with a "rejected" replacement left behind
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  await Promise.all([brain.reject(env, cfg, bk(sqlite, newId)), brain.cancel(env, cfg, bk(sqlite, oldId), "customer")]);
  assert.equal(rep(sqlite, newId).status === "active", false);
  assert.equal(bk(sqlite, newId).status === "pending", false, "no request left hanging");
});

test("DUPLICATE owner confirmation (double tap / concurrent): one swap, one message", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  const r = await Promise.all([brain.confirm(env, cfg, bk(sqlite, newId)), brain.confirm(env, cfg, bk(sqlite, newId)), brain.confirm(env, cfg, bk(sqlite, newId))]);
  assert.equal(r.filter((x) => x.done).length, 1);
  assert.equal(textsTo(PH).filter((t) => /άλλαξε/.test(t)).length, 1);
  assert.equal(active(sqlite).length, 1);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  await owner(f, "ok", newId); // a later extra tap
  assert.equal(textsTo(PH).filter((t) => /άλλαξε/.test(t)).length, 1);
});

test("OVERLAP with the original: allowed (only the original is excluded); overlap with ANOTHER customer: refused", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f, PH, 0);
  const old = bk(sqlite, oldId);
  const without = new Set(await brain.availability(env, cfg, 60));
  const withEx = await brain.availability(env, cfg, 60, old);
  const overlapSlot = withEx.find((t) => t !== old.start && t < old.end && t + 3600e3 > old.start);
  assert.ok(overlapSlot, "a slot overlapping the original exists once it is excluded");
  assert.equal(without.has(overlapSlot), false, "without exclusion it is blocked");
  // request the overlapping slot
  f.ai.next = J({ action: "reschedule", booking_id: oldId, slot: tsToLocal(overlapSlot, cfg.timezone), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(PH, "λίγο αργότερα", nextId()), "https://bot");
  const nu = rows(sqlite, "SELECT * FROM bookings WHERE status='pending'")[0];
  assert.ok(nu, "overlapping replacement accepted"); assert.equal(nu.start, overlapSlot);
  await owner(f, "ok", nu.id);
  assert.equal(bk(sqlite, oldId).status, "cancelled"); assert.equal(bk(sqlite, nu.id).status, "confirmed");
  // another customer's appointment still blocks
  const otherId = await bookConfirmed(f, PH2, 10);
  const other = bk(sqlite, otherId);
  const mine = await bookConfirmed(f, "35799333333", 14);
  const clash = tsToLocal(other.start, cfg.timezone);
  f.ai.next = J({ action: "reschedule", booking_id: mine, slot: clash, service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh("35799333333", "στην ίδια ώρα", nextId()), "https://bot");
  assert.equal(bk(sqlite, mine).status, "confirmed", "original untouched");
  assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE old_id=?", mine).filter((r) => r.status === "active").length, 0, "failed request must not leave an active request");
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE start=? AND status IN ('pending','confirmed')", other.start).length, 1);
  assert.match(lastTo("35799333333"), /δεν είναι πλέον ελεύθερη/);
  // a request that failed must not block a new valid one
  assert.ok(await askReschedule(f, mine, 20, "35799333333"));
});

test("AUTO mode: the swap is immediate and atomic; the original is cancelled only because the new one is confirmed", async () => {
  const f = fresh({}, { confirm_mode: "auto" }); const { sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, newId).status, "confirmed");
  assert.equal(rep(sqlite, newId).status, "done");
  assert.equal(active(sqlite).length, 1);
  assert.match(lastTo(PH), /άλλαξε|Εντάξει/);
});

test("Google Calendar: creation fails on approval, deletion fails too: states stay correct and retries never duplicate", async () => {
  const f = withCalendar({ confirm_mode: "owner" }); const { env, cfg, sqlite, events } = f;
  const oldId = await bookConfirmed(f);
  assert.equal(events.size, 1);
  const oldEvent = bk(sqlite, oldId).gcal_id; assert.ok(oldEvent);
  const newId = await askReschedule(f, oldId, 6);
  assert.equal(events.size, 1, "no calendar change before approval");
  f.mode.create = "fail"; f.mode.del = "fail";
  await owner(f, "ok", newId);
  assert.equal(bk(sqlite, newId).status, "confirmed");
  assert.equal(bk(sqlite, newId).gcal_id, null);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, oldId).gcal_id, oldEvent, "old event id kept so the delete can be retried");
  assert.ok(textsTo(OWNER).some((t) => /Google Calendar δεν ενημερώθηκε/.test(t)));
  assert.match(lastTo(PH), /άλλαξε/, "customer still gets a normal answer");
  f.mode.create = "ok"; f.mode.del = "ok";
  await brain.retryCalendar(env, [cfg]);
  await brain.retryCalendar(env, [cfg]); // twice: still no duplicates
  assert.equal(bk(sqlite, newId).gcal_id, gcal.eventId(newId));
  assert.equal(bk(sqlite, oldId).gcal_id, null);
  assert.deepEqual([...events.keys()], [gcal.eventId(newId)], "exactly one event: the new one");
});

test("Google Calendar: the original's own event does not block its replacement, and a rejected request leaves the calendar alone", async () => {
  const f = withCalendar({ confirm_mode: "owner" }); const { env, cfg, sqlite, events } = f;
  const oldId = await bookConfirmed(f);
  const old = bk(sqlite, oldId);
  const noEx = await brain.availability(env, cfg, 60);
  const ex = await brain.availability(env, cfg, 60, old);
  assert.ok(!noEx.includes(old.start) && ex.includes(old.start), "own event excluded only when moving this booking");
  const newId = await askReschedule(f, oldId, 6);
  await owner(f, "no", newId);
  assert.deepEqual([...events.keys()], [old.gcal_id]);
  assert.equal(bk(sqlite, oldId).status, "confirmed");
});

test("Google Calendar: deleting an event that is already gone counts as success", async () => {
  const f = withCalendar({ confirm_mode: "auto" }); const { sqlite, events } = f;
  const oldId = await bookConfirmed(f);
  events.clear();
  const newId = await askReschedule(f, oldId, 6);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, oldId).gcal_id, null);
  assert.equal(bk(sqlite, newId).status, "confirmed");
});

test("CROSS-TENANT: another business or another customer cannot create, approve, reject or void a replacement", async () => {
  const f = fresh(); const { env, ai, sqlite } = f;
  const A = { ...BASE, id: "clinic-a", wa_phone_id: "PID", owner_phone: "35799000001" };
  const B = { ...BASE, id: "clinic-b", wa_phone_id: "PID", owner_phone: "35799000002" };
  ai.next = J({ action: "book", slot: await slotAt(env, A), service: "cleaning", name: "Μαρία" });
  await custYes(env, A, wh(PH, "κλείσε", nextId()), "https://bot");
  const oldId = rows(sqlite, "SELECT * FROM bookings WHERE client='clinic-a'")[0].id;
  await brain.onOwner(env, A, btn("35799000001", nextId(), `ok:${oldId}`), "https://bot");
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  // same phone writes to business B and names A's booking id
  ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, B, 6), service: "cleaning", name: "Μαρία" });
  await custYes(env, B, wh(PH, "αλλαγή", nextId()), "https://bot");
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE client='clinic-b'").length, 0);
  // a different customer of A cannot move PH's booking
  ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, A, 6), service: "cleaning", name: "x" });
  await custYes(env, A, wh(PH2, "αλλαγή", nextId()), "https://bot");
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
  // db level
  const mk = (id, client, phone, startTs) => ({ id, client, phone, name: "n", service: "cleaning", reason: "", start: startTs, end: startTs + 3600e3, status: "pending" });
  const far = Date.now() + 9 * 864e5;
  assert.equal((await db.requestReplacement(env.DB, mk("n1", "clinic-b", PH, far), oldId)).ok, false);
  assert.equal((await db.requestReplacement(env.DB, mk("n2", "clinic-a", PH2, far), oldId)).ok, false);
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE id IN ('n1','n2')").length, 0, "no orphan booking either");
  // a real request in A cannot be decided by B's owner
  const newId = await (async () => { ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, A, 6), service: "cleaning", name: "Μαρία" }); await custYes(env, A, wh(PH, "αλλαγή", nextId()), "https://bot"); return rows(sqlite, "SELECT * FROM replacements")[0].new_id; })();
  await brain.onOwner(env, B, btn("35799000002", nextId(), `ok:${newId}`), "https://bot");
  await brain.onOwner(env, B, btn("35799000002", nextId(), `no:${newId}`), "https://bot");
  assert.equal(rep(sqlite, newId).status, "active");
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.equal(bk(sqlite, newId).status, "pending");
  assert.equal((await brain.confirm(env, B, bk(sqlite, newId))).done, false, "even called directly with the wrong business");
  assert.equal((await brain.reject(env, B, bk(sqlite, newId))).done, false);
  assert.equal(rep(sqlite, newId).status, "active");
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 1);
});

test("a reschedule of a cancelled / unknown booking never creates anything; owner page marks pending change requests", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  const sess = await auth.issue(env, auth.bizScope(cfg.id, "session"), 600);
  const html = await (await business(bizReq(cfg, sess), env, cfg, new URL(`https://bot/b/${cfg.id}`))).text();
  assert.match(html, /Αίτημα αλλαγής/);
  await brain.cancel(env, cfg, bk(sqlite, oldId), "business");
  const before = rows(sqlite, "SELECT * FROM bookings").length;
  f.ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, cfg, 9), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(PH, "ξανά", nextId()), "https://bot");
  assert.equal(rows(sqlite, "SELECT * FROM bookings").length, before);
  void newId;
});



// ---------------- Codex review corrections ----------------
const snapshot = (sqlite) => JSON.stringify([rows(sqlite, "SELECT id,status,gcal_id FROM bookings ORDER BY id"), rows(sqlite, "SELECT new_id,status FROM replacements ORDER BY new_id")]);

test("OWNER cancels the original from the business page: the waiting replacement is cancelled too, a late approval is refused", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  const sess = await auth.issue(env, auth.bizScope(cfg.id, "session"), 600);
  const res = await business(bizReq(cfg, sess, "", { method: "POST", body: new URLSearchParams({ id: oldId, act: "cancel" }), headers: { origin: "https://bot" } }), env, cfg, new URL(`https://bot/b/${cfg.id}`));
  assert.equal(res.status, 303);
  assert.equal(bk(sqlite, oldId).status, "cancelled");
  assert.equal(bk(sqlite, newId).status, "cancelled");
  assert.equal(rep(sqlite, newId).status, "void");
  await owner(f, "ok", newId);
  assert.equal(bk(sqlite, newId).status, "cancelled", "stale approval must not confirm anything");
  assert.equal(active(sqlite).length, 0);
});

test("ANY cancel path of the original (owner API call, automatic) cancels the waiting request; stale approval of an orphan is refused and closed", async () => {
  for (const by of ["business", "owner", "silent"]) {
    const f = fresh(); const { env, cfg, sqlite } = f;
    const oldId = await bookConfirmed(f);
    const newId = await askReschedule(f, oldId, 6);
    await brain.cancel(env, cfg, bk(sqlite, oldId), by);
    assert.equal(bk(sqlite, newId).status, "cancelled", `by=${by}`);
    assert.equal(rep(sqlite, newId).status, "void", `by=${by}`);
  }
  // an original that vanished WITHOUT going through cancel() (e.g. edited directly): the approval is stale
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  sqlite.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(oldId);
  const r = await brain.confirm(env, cfg, bk(sqlite, newId));
  assert.equal(r.done, false);
  assert.equal(bk(sqlite, newId).status, "cancelled", "the request is closed, it does not become a confirmed booking");
  assert.equal(rep(sqlite, newId).status, "void");
  assert.equal(active(sqlite).length, 0);
});

test("EXPIRY is enforced at approval time even if the hourly job has not run", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const oldId = await bookConfirmed(f);
  const newId = await askReschedule(f, oldId, 6);
  const exp = rep(sqlite, newId).expires_at;
  assert.ok(exp > Date.now() + 23 * 3600e3 && exp <= Date.now() + 24 * 3600e3 + 5000, "expires_at is set 24h ahead");
  sqlite.prepare("UPDATE replacements SET expires_at=? WHERE new_id=?").run(Date.now() - 1, newId); // deadline passed, cron never ran
  const r = await brain.confirm(env, cfg, bk(sqlite, newId));
  assert.equal(r.done, false);
  assert.equal(bk(sqlite, oldId).status, "confirmed", "original is kept");
  assert.equal(bk(sqlite, newId).status, "expired");
  assert.equal(rep(sqlite, newId).status, "expired");
  assert.match(lastTo(PH), /δεν επιβεβαιώθηκε εγκαίρως/);
  // exact boundary: expires_at == now is expired; one ms before is still valid
  const g = fresh(); const oid = await bookConfirmed(g); const nid = await askReschedule(g, oid, 6);
  const t = Date.now();
  assert.deepEqual(await db.finalizeReplacement(g.env.DB, g.cfg.id, nid, rep(g.sqlite, nid).expires_at), { ok: false, reason: "expired" });
  assert.equal(bk(g.sqlite, oid).status, "confirmed");
  assert.deepEqual(await db.finalizeReplacement(g.env.DB, g.cfg.id, nid, rep(g.sqlite, nid).expires_at - 1), { ok: true });
  void t;
});

test("CALENDAR identity: an unrelated event with the SAME start/end as the original still blocks; only the original's own event id is ignored", async () => {
  const f = withCalendar({ confirm_mode: "owner" }); const { env, cfg, sqlite, events } = f;
  const oldId = await bookConfirmed(f);
  const old = bk(sqlite, oldId);
  const ev = events.get(old.gcal_id);
  events.set("someoneelse", { start: ev.start, end: ev.end }); // different event, identical times
  assert.ok(!(await brain.availability(env, cfg, 60, old)).includes(old.start), "unrelated event keeps the slot blocked");
  events.delete("someoneelse");
  assert.ok((await brain.availability(env, cfg, 60, old)).includes(old.start), "own event (by id) does not block");
  // a request for the blocked slot is refused as taken and leaves nothing behind
  events.set("someoneelse", { start: ev.start, end: ev.end });
  f.ai.next = J({ action: "reschedule", booking_id: oldId, slot: tsToLocal(old.start, cfg.timezone), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(PH, "ίδια ώρα", nextId()), "https://bot");
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
  assert.equal(bk(sqlite, oldId).status, "confirmed");
  assert.match(lastTo(PH), /δεν είναι πλέον ελεύθερη/);
});

test("CALENDAR identity cannot be established (no stored event id) -> nothing is excluded, the slot stays blocked", async () => {
  const f = withCalendar({ confirm_mode: "owner" }); const { env, cfg, sqlite, events } = f;
  const oldId = await bookConfirmed(f);
  sqlite.prepare("UPDATE bookings SET gcal_id=NULL WHERE id=?").run(oldId); // e.g. the calendar write never succeeded
  const old = bk(sqlite, oldId);
  assert.ok(!(await brain.availability(env, cfg, 60, old)).includes(old.start), "event of unknown identity keeps blocking");
  void events;
});

test("CALENDAR read failure or too many events while moving: fails safely (clear message, human called, nothing changed)", async () => {
  for (const mode of ["fail", "paged"]) {
    const f = withCalendar({ confirm_mode: "owner" }); const { env, cfg, sqlite } = f;
    const oldId = await bookConfirmed(f);
    const before = snapshot(sqlite);
    f.mode.list = mode;
    f.ai.next = J({ action: "reschedule", booking_id: oldId, slot: await slotAt(env, cfg, 6).catch(() => "2030-01-01T10:00"), service: "cleaning", name: "Μαρία" });
    await custYes(env, cfg, wh(PH, "αλλαγή", nextId()), "https://bot");
    assert.match(lastTo(PH), /τεχνικό πρόβλημα/, mode);
    assert.equal(snapshot(sqlite), before, `nothing changed (${mode})`);
    assert.ok((await db.getContact(env.DB, cfg.id, PH)).paused, "handed to a human");
  }
});

test("ATOMICITY: every failed condition leaves the data untouched; the request+booking insert is all-or-nothing", async () => {
  const mkState = async () => { const f = fresh(); const oldId = await bookConfirmed(f); const newId = await askReschedule(f, oldId, 6); return { f, oldId, newId }; };
  const conds = {
    "replacement no longer pending": (s) => s.f.sqlite.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(s.newId),
    "original no longer active": (s) => s.f.sqlite.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(s.oldId),
    "request already closed": (s) => s.f.sqlite.prepare("UPDATE replacements SET status='void' WHERE new_id=?").run(s.newId),
    "request expired": (s) => s.f.sqlite.prepare("UPDATE replacements SET expires_at=1 WHERE new_id=?").run(s.newId),
  };
  for (const [name, breakIt] of Object.entries(conds)) {
    const s = await mkState();
    breakIt(s);
    const before = snapshot(s.f.sqlite);
    const r = await db.finalizeReplacement(s.f.env.DB, s.f.cfg.id, s.newId);
    assert.equal(r.ok, false, name);
    assert.equal(snapshot(s.f.sqlite), before, `${name}: nothing may change`);
  }
  // no half swap: original confirmed <=> replacement not confirmed, after the happy path too
  const s = await mkState();
  assert.deepEqual(await db.finalizeReplacement(s.f.env.DB, s.f.cfg.id, s.newId), { ok: true });
  assert.equal(bk(s.f.sqlite, s.oldId).status, "cancelled"); assert.equal(bk(s.f.sqlite, s.newId).status, "confirmed");
  assert.deepEqual(await db.finalizeReplacement(s.f.env.DB, s.f.cfg.id, s.newId), { ok: false, reason: "stale" }, "second approval is a no-op");
  // batch semantics: an error in a later statement rolls back the earlier ones (D1 batch = one transaction)
  const t = fresh();
  await assert.rejects(t.env.DB.batch([
    t.env.DB.prepare("INSERT INTO corrections (client, question, answer, ts) VALUES ('c','q','a',1)"),
    t.env.DB.prepare("INSERT INTO nonexistent_table VALUES (1)"),
  ]));
  assert.equal(rows(t.sqlite, "SELECT * FROM corrections").length, 0);
});


// ---------------- Codex review round 2 ----------------
// DB wrapper for fault injection: throws on the first statement whose SQL contains `h.fail`, and can run a hook
// just before the next batch (to simulate "another request arrives while this one is paused").
function faulty(DB) {
  const h = { fail: null, before: null };
  const wrap = (st) => ({
    sql: st.sql,
    bind: (...a) => wrap(st.bind(...a)),
    run: (...x) => st.run(...x), all: (...x) => st.all(...x), first: (...x) => st.first(...x),
    runSync: () => { if (h.fail && st.sql.includes(h.fail)) { h.fail = null; throw new Error("injected DB failure"); } return st.runSync(); },
  });
  return { h, DB: { prepare: (q) => wrap(DB.prepare(q)), batch: async (l) => { if (h.before) { const f = h.before; h.before = null; await f(); } return DB.batch(l); } } };
}
const mkB = (cfg, id, phone, startTs, status = "pending") => ({ id, client: cfg.id, phone, name: "n", service: "cleaning", reason: "", start: startTs, end: startTs + 3600e3, status });

test("NO CHAINS: a waiting replacement cannot itself be rescheduled (A confirmed -> B pending -> C refused), enforced by the database", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const A = await bookConfirmed(f);
  const B = await askReschedule(f, A, 6);
  const before = snapshot(sqlite);
  // through the customer conversation
  f.ai.next = J({ action: "reschedule", booking_id: B, slot: await slotAt(env, cfg, 12), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(PH, "άλλη αλλαγή", nextId()), "https://bot");
  assert.match(lastTo(PH), /ήδη αίτημα αλλαγής σε αναμονή/);
  assert.equal(snapshot(sqlite), before, "nothing created");
  // directly at database level (does not rely on the brain's pre-check)
  const r = await db.requestReplacement(env.DB, mkB(cfg, "cc", PH, Date.now() + 20 * 864e5), B);
  assert.deepEqual(r, { ok: false, reason: "nested" });
  assert.equal(snapshot(sqlite), before, "no orphan booking, no request");
  // the original A is still protected by the one-active-request index
  assert.deepEqual(await db.requestReplacement(env.DB, mkB(cfg, "cd", PH, Date.now() + 21 * 864e5), A), { ok: false, reason: "open" });
  // once B is APPROVED it is an ordinary booking again and can be rescheduled normally
  await owner(f, "ok", B);
  const C = await askReschedule(f, B, 12);
  assert.ok(C, "a confirmed (ex-replacement) booking can be moved");
  await owner(f, "ok", C);
  assert.deepEqual(rows(sqlite, "SELECT status FROM bookings WHERE status IN ('pending','confirmed')").map((x) => x.status), ["confirmed"], "exactly one live appointment at the end");
  assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE status='active'").length, 0);
  // a REJECTED / cancelled replacement is not active any more: it is no chain risk and the original can be moved again
  const g = fresh(); const A2 = await bookConfirmed(g); const B2 = await askReschedule(g, A2, 6);
  await owner(g, "no", B2);
  assert.ok(await askReschedule(g, A2, 8), "original can ask again after a rejection");
});

test("TERMINAL transitions are atomic: an injected DB failure leaves request AND booking untouched, a retry works (reject, expiry, cancel of the request, cancel of the original)", async () => {
  const scenarios = {
    reject: { run: (e, cfg, s) => brain.reject(e, cfg, bk(s.sqlite, s.B)), ok: (s) => [bk(s.sqlite, s.A).status, bk(s.sqlite, s.B).status, rep(s.sqlite, s.B).status].join() === "confirmed,rejected,void" },
    expire: { prep: (s) => s.sqlite.prepare("UPDATE replacements SET expires_at=1 WHERE new_id=?").run(s.B), run: (e, cfg) => brain.expireReplacements(e, [cfg]), ok: (s) => [bk(s.sqlite, s.A).status, bk(s.sqlite, s.B).status, rep(s.sqlite, s.B).status].join() === "confirmed,expired,expired" },
    cancelRequest: { run: (e, cfg, s) => brain.cancel(e, cfg, bk(s.sqlite, s.B), "customer"), ok: (s) => [bk(s.sqlite, s.A).status, bk(s.sqlite, s.B).status, rep(s.sqlite, s.B).status].join() === "confirmed,cancelled,void" },
    cancelOriginal: { run: (e, cfg, s) => brain.cancel(e, cfg, bk(s.sqlite, s.A), "business"), ok: (s) => [bk(s.sqlite, s.A).status, bk(s.sqlite, s.B).status, rep(s.sqlite, s.B).status].join() === "cancelled,cancelled,void" },
  };
  for (const [name, sc] of Object.entries(scenarios)) {
    for (const failAt of ["UPDATE bookings SET status", "UPDATE replacements SET status"]) { // fail at the 1st, then at a later statement
      const f = fresh(); const A = await bookConfirmed(f); const B = await askReschedule(f, A, 6);
      const s = { ...f, A, B };
      sc.prep?.(s);
      const { h, DB } = faulty(f.env.DB);
      const fenv = { ...f.env, DB };
      const before = snapshot(f.sqlite);
      h.fail = failAt;
      await assert.rejects(Promise.resolve().then(() => sc.run(fenv, f.cfg, s)), /injected/, `${name}@${failAt}`);
      assert.equal(snapshot(f.sqlite), before, `${name}@${failAt}: failure must leave NOTHING half-done`);
      if (name === "expire") assert.equal((await db.staleReplacements(f.env.DB)).length, 1, "still found by the next cron run");
      await sc.run(f.env, f.cfg, s); // retry without the fault
      assert.ok(sc.ok(s), `${name}@${failAt}: retry completes (${snapshot(f.sqlite)})`);
      await sc.run(f.env, f.cfg, s); // and repeating is harmless
      assert.ok(sc.ok(s), `${name}: idempotent`);
    }
  }
});

test("CANCEL vs CREATE race, both orders, deterministic: the original is never cancelled while a request stays active", async () => {
  // order 1: the request is created AFTER cancel() decided what to do but BEFORE its transaction runs
  { const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookConfirmed(f);
    const { h, DB } = faulty(env.DB); const fenv = { ...env, DB };
    h.before = async () => { assert.deepEqual(await db.requestReplacement(env.DB, mkB(cfg, "late1", PH, Date.now() + 15 * 864e5), A), { ok: true }); };
    const r = await brain.cancel(fenv, cfg, bk(sqlite, A), "customer");
    assert.equal(r.done, true);
    assert.deepEqual([bk(sqlite, A).status, bk(sqlite, "late1").status, rep(sqlite, "late1").status], ["cancelled", "cancelled", "void"], "late request was cascaded in the same transaction"); }
  // order 2: cancel completes first, then the request arrives -> refused, nothing left behind
  { const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookConfirmed(f);
    await brain.cancel(env, cfg, bk(sqlite, A), "business");
    const before = snapshot(sqlite);
    assert.deepEqual(await db.requestReplacement(env.DB, mkB(cfg, "late2", PH, Date.now() + 15 * 864e5), A), { ok: false, reason: "taken" });
    assert.equal(snapshot(sqlite), before, "no orphan booking or request"); }
  // true concurrency in both call orders
  for (const order of [0, 1]) {
    const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookConfirmed(f);
    const ops = [() => brain.cancel(env, cfg, bk(sqlite, A), "customer"), () => db.requestReplacement(env.DB, mkB(cfg, "race", PH, Date.now() + 15 * 864e5), A)];
    await Promise.all(order ? ops.reverse().map((o) => o()) : ops.map((o) => o()));
    const a = bk(sqlite, A).status;
    assert.equal(a, "cancelled");
    assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE status='active'").length, 0, `order ${order}: no request left active`);
    assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE status IN ('pending','confirmed')").length, 0, `order ${order}: no orphan pending booking`);
  }
});


// ---------------- Codex review round 3 ----------------
async function bookPending(f, phone = PH, slotIdx = 0) {
  const { env, cfg, ai, sqlite } = f;
  const before = new Set(rows(sqlite, "SELECT id FROM bookings").map((r) => r.id));
  ai.next = J({ action: "book", slot: await slotAt(env, cfg, slotIdx), service: "cleaning", name: "Μαρία" });
  await custYes(env, cfg, wh(phone, "κλείσε", nextId()), "https://bot");
  const b = rows(sqlite, "SELECT * FROM bookings").find((r) => !before.has(r.id));
  assert.equal(b.status, "pending");
  return b.id;
}
const seedOtherTenant = (sqlite, id, startTs, status = "pending") =>
  sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,gcal_id,created) VALUES (?,?,?,?,?,?,?,?,?,NULL,?)")
    .run(id, "other-biz", "35799555555", "Ξένος", "cleaning", "", startTs, startTs + 3600e3, status, Date.now());

test("CROSS-TENANT ID COLLISION: a request can never attach to another business's booking, nothing of theirs changes, no notification to them", async () => {
  for (const overlap of [false, true]) {
    const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookConfirmed(f);
    const t0 = Date.now() + 30 * 864e5;
    // the foreign booking: pending, other business, other phone; same id the new replacement would get
    seedOtherTenant(sqlite, "dup-id", overlap ? bk(sqlite, A).start + 7 * 864e5 : t0);
    // the new replacement overlaps the foreign booking's time too when overlap=true (first INSERT => 0 changes for two reasons)
    const nb = { ...mkB(cfg, "dup-id", PH, overlap ? bk(sqlite, A).start + 7 * 864e5 : t0 + 5 * 864e5), };
    const before = snapshot(sqlite);
    const r = await db.requestReplacement(env.DB, nb, A);
    assert.equal(r.ok, false, "refused");
    assert.equal(snapshot(sqlite), before, "no request row, nothing changed anywhere");
    assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
    // later expiry / cron / owner actions can never reach the foreign booking
    await brain.expireReplacements(env, [cfg]);
    await brain.hourly?.(env, [cfg]).catch?.(() => {});
    assert.equal(bk(sqlite, "dup-id").status, "pending", "foreign booking untouched");
    assert.equal(snapshot(sqlite), before);
    assert.equal(textsTo("35799555555").length, 0, "foreign customer never notified");
    // direct calls with the foreign id, as the wrong business
    assert.equal(await db.terminateReplacement(env.DB, cfg.id, "dup-id", "expired", "expired", { expiredBy: Date.now() + 1e12 }), false);
    assert.deepEqual(await db.finalizeReplacement(env.DB, cfg.id, "dup-id"), { ok: false, reason: "stale" });
    assert.equal(await db.getBookingOf(env.DB, cfg.id, "dup-id"), null);
    assert.equal((await brain.reject(env, cfg, bk(sqlite, "dup-id"))).done, false);
    assert.equal(bk(sqlite, "dup-id").status, "pending");
  }
  // a replacement row crafted for the foreign id (a corrupted/legacy row) still cannot move the foreign booking
  const g = fresh(); const A = await bookConfirmed(g);
  seedOtherTenant(g.sqlite, "dup2", Date.now() + 40 * 864e5);
  g.sqlite.prepare("INSERT INTO replacements (new_id,old_id,client,phone,status,ts,expires_at) VALUES ('dup2',?,?,?, 'active',1,2)").run(A, g.cfg.id, PH);
  const snap = snapshot(g.sqlite);
  await brain.expireReplacements(g.env, [g.cfg]);
  assert.equal(bk(g.sqlite, "dup2").status, "pending", "foreign booking is not expired");
  assert.equal(textsTo("35799555555").length, 0);
  void snap;
  // full-length UUIDs for new bookings
  const h = fresh(); const B = await bookConfirmed(h);
  assert.match(B, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test("REJECT of a pending ORIGINAL cascades to its waiting replacement, atomically; the customer is not told the original 'stays'", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f;
  const A = await bookPending(f);
  const B = await askReschedule(f, A, 6);
  assert.ok(B, "replacement requested on a pending original");
  const nBefore = textsTo(PH).length;
  await owner(f, "no", A);
  assert.deepEqual([bk(sqlite, A).status, bk(sqlite, B).status, rep(sqlite, B).status], ["rejected", "cancelled", "void"]);
  assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE status='active'").length, 0);
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE status IN ('pending','confirmed')").length, 0);
  await brain.expireReplacements(env, [cfg]);
  const all = textsTo(PH).slice(nBefore).join("\n");
  assert.ok(all.length > 0, "customer is informed");
  assert.doesNotMatch(all, /ΠΑΡΑΜΕΝΕΙ|παραμένει|STAYS|stays/i, "never claims an inactive original stays");
  // approving the (now cancelled) replacement is refused
  assert.equal((await brain.confirm(env, cfg, bk(sqlite, B))).done, false);
  // legacy / orphan: original already inactive, request still active -> expiry closes it with a neutral message
  const g = fresh(); const A2 = await bookPending(g); const B2 = await askReschedule(g, A2, 6);
  g.sqlite.prepare("UPDATE bookings SET status='rejected' WHERE id=?").run(A2);
  g.sqlite.prepare("UPDATE replacements SET expires_at=1 WHERE new_id=?").run(B2);
  await brain.expireReplacements(g.env, [g.cfg]);
  assert.equal(rep(g.sqlite, B2).status, "expired");
  assert.doesNotMatch(textsTo(PH).at(-1), /ΠΑΡΑΜΕΝΕΙ|παραμένει/i);
});

test("REJECT vs CREATE race, both orders, deterministic; rollback and retry", async () => {
  // request arrives after reject() chose its path but before its transaction: cascaded
  { const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookPending(f);
    const { h, DB } = faulty(env.DB); const fenv = { ...env, DB };
    h.before = async () => { assert.deepEqual(await db.requestReplacement(env.DB, mkB(cfg, "late-r", PH, Date.now() + 15 * 864e5), A), { ok: true }); };
    assert.equal((await brain.reject(fenv, cfg, bk(sqlite, A))).done, true);
    assert.deepEqual([bk(sqlite, A).status, bk(sqlite, "late-r").status, rep(sqlite, "late-r").status], ["rejected", "cancelled", "void"]); }
  // reject first, request after: refused, no orphan
  { const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookPending(f);
    await brain.reject(env, cfg, bk(sqlite, A));
    const before = snapshot(sqlite);
    assert.equal((await db.requestReplacement(env.DB, mkB(cfg, "late-s", PH, Date.now() + 15 * 864e5), A)).ok, false);
    assert.equal(snapshot(sqlite), before); }
  // true concurrency, both call orders
  for (const order of [0, 1]) {
    const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookPending(f);
    const ops = [() => brain.reject(env, cfg, bk(sqlite, A)), () => db.requestReplacement(env.DB, mkB(cfg, "race-r", PH, Date.now() + 15 * 864e5), A)];
    await Promise.all((order ? ops.reverse() : ops).map((o) => o()));
    assert.equal(bk(sqlite, A).status, "rejected");
    assert.equal(rows(sqlite, "SELECT * FROM replacements WHERE status='active'").length, 0, `order ${order}`);
    assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE status IN ('pending','confirmed')").length, 0, `order ${order}`);
  }
  // fault injection: failure inside the reject transaction leaves everything as it was; retry completes
  for (const failAt of ["UPDATE bookings SET status", "UPDATE replacements SET status"]) {
    const f = fresh(); const { cfg, sqlite } = f; const A = await bookPending(f); const B = await askReschedule(f, A, 6);
    const { h, DB } = faulty(f.env.DB); const fenv = { ...f.env, DB };
    const before = snapshot(sqlite); h.fail = failAt;
    await assert.rejects(Promise.resolve().then(() => brain.reject(fenv, cfg, bk(sqlite, A))), /injected/);
    assert.equal(snapshot(sqlite), before, failAt);
    assert.equal((await brain.reject(f.env, cfg, bk(sqlite, A))).done, true);
    assert.deepEqual([bk(sqlite, A).status, bk(sqlite, B).status, rep(sqlite, B).status], ["rejected", "cancelled", "void"]);
    assert.equal((await brain.reject(f.env, cfg, bk(sqlite, A))).done, false, "repeat is harmless");
  }
});


// ---------------- Final P0-02 fix: second INSERT only if the first one really inserted ----------------
test("PRE-EXISTING booking with identical id/client/phone/start/end/created: the request is NOT attached (first INSERT wrote 0 rows)", async () => {
  const f = fresh(); const { env, cfg, sqlite } = f; const A = await bookConfirmed(f);
  const ts = Date.now(), start = Date.now() + 33 * 864e5;
  const twin = { ...mkB(cfg, "twin-id", PH, start), status: "pending" };
  // a booking that is byte-for-byte what the new one would be, created by someone else earlier (even same ts)
  sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,gcal_id,created) VALUES (?,?,?,?,?,?,?,?,'pending',NULL,?)")
    .run(twin.id, twin.client, twin.phone, twin.name, twin.service, twin.reason, twin.start, twin.end, ts);
  const before = snapshot(sqlite);
  const r = await db.requestReplacement(env.DB, twin, A, ts);
  assert.equal(r.ok, false);
  assert.equal(snapshot(sqlite), before, "no request row created; nothing changed");
  assert.equal(rows(sqlite, "SELECT * FROM replacements").length, 0);
  await brain.expireReplacements(env, [cfg]);
  assert.equal(bk(sqlite, "twin-id").status, "pending", "pre-existing booking untouched");
  // a normal request with the same ts still works
  assert.deepEqual(await db.requestReplacement(env.DB, mkB(cfg, "fresh-id", PH, start + 5 * 864e5), A, ts), { ok: true });
});

const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null; // e.g. ONLY=APPROVED node test/p002.mjs
for (const [name, fn] of tests.filter(([n]) => !only || only.test(n))) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 7).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-02 tests: ${tests.length - failed}/${tests.length} passed\n`);
process.exit(failed ? 1 : 0);
