// P0-04 safe customer cancellation tests (synthetic data only) (offline: fake D1 on node:sqlite, fake Meta, fake Google, fake AI). Run: npm test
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
const faulty = (DB) => {
  const h = { fail: null };
  const wrap = (st) => ({ sql: st.sql, bind: (...a) => wrap(st.bind(...a)), run: (...x) => st.run(...x), all: (...x) => st.all(...x), first: (...x) => st.first(...x),
    runSync: () => { if (h.fail && st.sql.includes(h.fail)) { h.fail = null; throw new Error("injected DB failure"); } return st.runSync(); } });
  return { h, DB: { prepare: (q) => wrap(DB.prepare(q)), batch: (l) => DB.batch(l) } };
};
const bookings = (sqlite, where = "1=1") => rows(sqlite, `SELECT * FROM bookings WHERE ${where}`);
const proposals = (sqlite) => rows(sqlite, "SELECT * FROM proposals ORDER BY ts, id");
const say = async (f, phone, text, out) => { f.ai.next = J(out); await brain.onCustomer(f.env, f.cfg, wh(phone, text, nextId()), "https://bot"); };
// the buttons of the LAST proposal message sent to this phone (what WhatsApp would show)
const proposalButtons = (phone) => {
  const m = net.sent.filter((x) => x.to === phone && x.type === "interactive" && x.interactive.action.buttons.some((b) => /^c[fx]:/.test(b.reply.id))).at(-1);
  return m ? { yes: m.interactive.action.buttons[0].reply.id, no: m.interactive.action.buttons[1].reply.id, titles: m.interactive.action.buttons.map((b) => b.reply.title), text: m.interactive.body.text } : null;
};
const press = (f, from, id, cfg = f.cfg) => brain.onCustomer(f.env, cfg, btn(from, nextId(), id), "https://bot");
const goodBook = async (f, over = {}, idx = 0) => ({ action: "book", slot: await slotAt(f.env, f.cfg, idx), service: "cleaning", name: "Μαρία Π.", ...over });



const outgoing = () => JSON.stringify(net.sent);
const toOwner = () => net.sent.filter((m) => m.to === OWNER);
const snap = (sqlite) => JSON.stringify(["bookings", "proposals", "replacements"].map((t) => rows(sqlite, `SELECT * FROM ${t} ORDER BY 1`)));
const askCancel = async (f, id, phone = PH) => { await say(f, phone, "ακύρωση", { action: "cancel", booking_id: id, reply: "Ακυρώθηκε." }); return proposalButtons(phone); };
const cprop = (sqlite) => proposals(sqlite).filter((p) => p.type === "cancel");

test("ACCIDENTAL MODEL ACTION: a 'cancel' action only creates a proposal; text, list rows, template buttons, other prefixes never cancel", async () => {
  const f = fresh(); const A = await bookConfirmed(f);
  const b = await askCancel(f, A); assert.ok(b, "summary with Yes/No buttons"); assert.match(b.text, /Να ακυρώσω/);
  assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.equal(cprop(f.sqlite).length, 1); assert.doesNotMatch(outgoing(), /ακυρώθηκε:/);
  const id = b.yes.slice(3);
  for (const text of ["ναι", "yes", "cf:" + id, "CF:" + id, "ok"]) { f.ai.next = J({ action: "none", reply: "ok" }); await brain.onCustomer(f.env, f.cfg, wh(PH, text, nextId()), "https://bot"); }
  for (const [kind, payload] of [["list_reply", { list_reply: { id: "cf:" + id, title: "x" } }], ["template", { button: { payload: "cf:" + id, text: "x" } }]]) {
    const raw = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "PID" }, messages: [kind === "template" ? { from: PH, id: nextId(), type: "button", button: payload.button } : { from: PH, id: nextId(), type: "interactive", interactive: payload }] } }] }] };
    await brain.onCustomer(f.env, f.cfg, parseWebhook(raw)[0], "https://bot");
  }
  await press(f, PH, "xx:" + id); await press(f, PH, "cf:" + crypto.randomUUID());
  assert.equal(bk(f.sqlite, A).status, "confirmed", "still confirmed"); assert.equal(cprop(f.sqlite).filter((p) => p.status === "consumed").length, 0);
  assert.equal(toOwner().filter((m) => /Ακύρωση από πελάτη/.test(m.text?.body || "")).length, 0);
});

test("YES press: one transaction cancels the booking, its waiting replacement (cascade) and consumes the proposal; owner told once; calendar event removed", async () => {
  const f = withCalendar({ confirm_mode: "auto" }); const { sqlite } = f;
  await say(f, PH, "κλείσε", await goodBook(f)); await press(f, PH, proposalButtons(PH).yes);
  const A = bookings(sqlite)[0].id; assert.equal(f.events.size, 1);
  const b = await askCancel(f, A); await press(f, PH, b.yes);
  assert.equal(bk(sqlite, A).status, "cancelled"); assert.equal(cprop(sqlite)[0].status, "consumed"); assert.match(lastTo(PH), /Το ραντεβού σας ακυρώθηκε/); assert.equal(f.events.size, 0, "calendar event deleted");
  assert.equal(toOwner().filter((m) => /Ακύρωση από πελάτη/.test(m.text?.body || "")).length, 1);
  // cascade: a waiting replacement request goes with its original
  const g = fresh(); const O = await bookConfirmed(g); const N = await askReschedule(g, O, 6); assert.equal(rep(g.sqlite, N).status, "active");
  const c2 = await askCancel(g, O); await press(g, PH, c2.yes);
  assert.deepEqual([bk(g.sqlite, O).status, bk(g.sqlite, N).status, rep(g.sqlite, N).status], ["cancelled", "cancelled", "void"]); await owner(g, "ok", N); assert.equal(bk(g.sqlite, N).status, "cancelled");
  // declining cancels nothing
  const h = fresh(); const H = await bookConfirmed(h); const c3 = await askCancel(h, H); await press(h, PH, c3.no); assert.equal(bk(h.sqlite, H).status, "confirmed"); assert.equal(cprop(h.sqlite)[0].status, "cancelled"); await press(h, PH, c3.yes); assert.equal(bk(h.sqlite, H).status, "confirmed", "declined proposal cannot be revived");
});

test("OWNERSHIP: another phone, another business, the owner, a foreign or invented booking id: no proposal, no cancellation", async () => {
  const f = fresh(); const A = await bookConfirmed(f);
  await say(f, PH2, "ακύρωση", { action: "cancel", booking_id: A, reply: "Ακυρώθηκε." });
  assert.equal(cprop(f.sqlite).length, 0); assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.doesNotMatch(lastTo(PH2), /^Ακυρώθηκε/);
  for (const bid of ["nope", "", "' OR 1=1 --", A.toUpperCase() + "x"]) await say(f, PH, "ακύρωση", { action: "cancel", booking_id: bid, reply: "Ακυρώθηκε." });
  assert.equal(cprop(f.sqlite).length, 0); f.sqlite.exec("UPDATE contacts SET paused=0; DELETE FROM rate"); // (invalid ids hand off to a human: pause)
  // wrong sender presses the real button
  const b = await askCancel(f, A); const id = b.yes.slice(3);
  await press(f, PH2, b.yes); assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.equal(cprop(f.sqlite)[0].status, "open"); assert.match(lastTo(PH2), /δεν ισχύει/);
  // same phone, other business
  const B = { ...f.cfg, id: "clinic-b", owner_phone: "35799000002" }; await press(f, PH, b.yes, B); assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.equal(cprop(f.sqlite)[0].status, "open");
  // the DB layer itself refuses a mismatching phone / tenant / booking even when called directly
  assert.equal((await db.cancelBooking(f.env.DB, f.cfg.id, A, { proposalId: id, phone: PH2 })).ok, false);
  assert.equal((await db.cancelBooking(f.env.DB, "clinic-b", A, { proposalId: id, phone: PH })).ok, false);
  const other = await bookConfirmed(f, PH2, 3); assert.equal((await db.cancelBooking(f.env.DB, f.cfg.id, other, { proposalId: id, phone: PH })).ok, false, "proposal is bound to ITS booking");
  assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.equal(bk(f.sqlite, other).status, "confirmed");
  await press(f, PH, b.yes); assert.equal(bk(f.sqlite, A).status, "cancelled"); // the rightful press still works
});

test("EXPIRY and REPLAY: 15-minute limit, single use; a second / duplicate press never cancels or notifies twice", async () => {
  const f = fresh(); const A = await bookConfirmed(f); const b = await askCancel(f, A);
  const p = cprop(f.sqlite)[0]; assert.equal(p.expires_at - p.ts, 15 * 60e3);
  f.sqlite.prepare("UPDATE proposals SET expires_at=? WHERE id=?").run(Date.now() - 1000, p.id);
  await press(f, PH, b.yes); assert.equal(bk(f.sqlite, A).status, "confirmed"); assert.equal(cprop(f.sqlite)[0].status, "expired"); assert.match(lastTo(PH), /έληξε/);
  assert.equal((await db.cancelBooking(f.env.DB, f.cfg.id, A, { proposalId: p.id, phone: PH })).ok, false, "DB gate: expired");
  const g = fresh(); const G = await bookConfirmed(g); const c = await askCancel(g, G); await press(g, PH, c.yes);
  const owners = toOwner().length; await press(g, PH, c.yes); await press(g, PH, c.yes);
  assert.equal(toOwner().length, owners, "replay: no second owner message"); assert.match(lastTo(PH), /δεν ισχύει/);
  // a new booking at a later time is not touched by replaying the old button
  await say(g, PH, "κλείσε", await goodBook(g, {}, 5)); await press(g, PH, proposalButtons(PH).yes); await press(g, PH, c.yes);
  assert.equal(bookings(g.sqlite).filter((x) => x.status !== "cancelled").length, 1);
});

test("RACE: two simultaneous presses cancel exactly once; an owner cancel racing the customer press leaves one consistent outcome", async () => {
  const f = fresh(); const A = await bookConfirmed(f); const b = await askCancel(f, A); const n = toOwner().length;
  await Promise.all([press(f, PH, b.yes), press(f, PH, b.yes)]);
  assert.equal(bk(f.sqlite, A).status, "cancelled"); assert.equal(toOwner().length - n, 1, "owner told exactly once");
  const g = fresh(); const G = await bookConfirmed(g); const c = await askCancel(g, G);
  await Promise.all([press(g, PH, c.yes), (async () => { const { cancel } = brain; await cancel(g.env, g.cfg, bk(g.sqlite, G), "owner"); })()]);
  assert.equal(bk(g.sqlite, G).status, "cancelled"); assert.ok(["consumed", "cancelled", "open"].includes(cprop(g.sqlite)[0].status));
  assert.equal(rows(g.sqlite, "SELECT * FROM bookings WHERE status IN ('pending','confirmed')").length, 0);
});

test("STALE booking: cancelled / rejected by someone else, or replaced, before the press: nothing is claimed; proposal closed", async () => {
  const f = fresh(); const A = await bookConfirmed(f); const b = await askCancel(f, A);
  await brain.cancel(f.env, f.cfg, bk(f.sqlite, A), "owner"); const n = textsTo(PH).length;
  await press(f, PH, b.yes); assert.match(lastTo(PH), /Δεν βρήκα το ραντεβού/); assert.doesNotMatch(textsTo(PH).slice(n).join(" "), /Το ραντεβού σας ακυρώθηκε/);
  assert.equal(cprop(f.sqlite)[0].status, "cancelled");
  // already cancelled booking asked again: no new proposal
  await say(f, PH, "ακύρωση", { action: "cancel", booking_id: A, reply: "Ακυρώθηκε." }); assert.equal(cprop(f.sqlite).length, 1); assert.doesNotMatch(lastTo(PH), /^Ακυρώθηκε/);
});

test("FAULT INJECTION: a DB failure at any step of cancel + cascade + consume rolls back everything; the button works again (retry); no false success", async () => {
  for (const failAt of ["UPDATE bookings SET status='cancelled' WHERE id=?", "UPDATE proposals SET status='consumed'", "UPDATE bookings SET status='cancelled' WHERE client=?", "UPDATE replacements SET status='void' WHERE client=? AND old_id=?", "UPDATE replacements SET status='void' WHERE client=? AND new_id=?"]) {
    const f = fresh(); const O = await bookConfirmed(f); const N = await askReschedule(f, O, 6); const b = await askCancel(f, O); const before = snap(f.sqlite);
    const { h, DB } = faulty(f.env.DB); h.fail = failAt.replace(/\?/g, "?"); const n = textsTo(PH).length;
    await brain.onCustomer({ ...f.env, DB }, f.cfg, btn(PH, nextId(), b.yes), "https://bot");
    assert.equal(snap(f.sqlite), before, `${failAt}: nothing changed`);
    const msgs = textsTo(PH).slice(n).join("\n"); assert.match(msgs, /Δεν έγινε καμία αλλαγή/); assert.doesNotMatch(msgs, /ακυρώθηκε/, "no false success");
    assert.equal(toOwner().filter((m) => /Ακύρωση από πελάτη/.test(m.text?.body || "")).length, 0);
    await press(f, PH, b.yes); // retry
    assert.deepEqual([bk(f.sqlite, O).status, bk(f.sqlite, N).status, rep(f.sqlite, N).status], ["cancelled", "cancelled", "void"], failAt);
  }
});

test("OWNER-authorized cancellation and the other paths are unchanged (business page cancel, owner button, reject cascade)", async () => {
  const f = fresh(); const O = await bookConfirmed(f); const N = await askReschedule(f, O, 6);
  assert.equal((await brain.cancel(f.env, f.cfg, bk(f.sqlite, O), "owner")).done, true);
  assert.deepEqual([bk(f.sqlite, O).status, bk(f.sqlite, N).status], ["cancelled", "cancelled"]);
  assert.equal((await brain.cancel(f.env, f.cfg, bk(f.sqlite, O), "owner")).done, false, "second cancel is a no-op");
  assert.equal((await brain.cancel(f.env, { ...f.cfg, id: "clinic-b" }, bk(f.sqlite, O), "owner")).done, false, "tenant guard");
});

test("STATUS RESPONSES: unverified booking / cancellation / change claims (second wordings round) never reach the customer; the DB status is sent; FAQ unchanged", async () => {
  const claims = ["Έχετε ραντεβού την Τρίτη στις 10:00.", "Σας περιμένουμε αύριο στις 11.", "I have put you down for Monday 09:00.", "Το ραντεβού σας μεταφέρθηκε στις 12:00", "Done! Cancelled.", "Εντάξει, το κανονίσαμε για Τετάρτη", "Ok, tomorrow 10:00 it is.", "Booked for you.", "To rantevou sas akirothike", "See you tomorrow at 10:00!"];
  for (const action of ["none", "handoff"]) for (const text of claims) {
    const f = fresh(); await say(f, PH, "ερώτηση", { action, reply: text });
    assert.ok(!textsTo(PH).join("\n").includes(text), `${action}: claim reached the customer: ${text}`);
    if (action === "none") assert.match(lastTo(PH), /Δεν υπάρχει ραντεβού|εκκρεμεί|Τα ραντεβού σας/, "deterministic status");
  }
  const g = fresh(); const A = await bookConfirmed(g); await say(g, PH, "τι έχω;", { action: "none", reply: "Το ραντεβού σας μεταφέρθηκε." });
  assert.match(lastTo(PH), /Επιβεβαιωμένο|επιβεβαιωμένο|Confirmed|Τα ραντεβού σας/); assert.ok(!/μεταφέρθηκε/.test(lastTo(PH))); assert.equal(bk(g.sqlite, A).status, "confirmed");
  for (const ok of ["Ανοίγουμε Δευτέρα με Παρασκευή 09:00-19:00.", "Cleaning costs 60 EUR.", "Έχετε ραντεβού ήδη;", "Free times: Tuesday 10:00, Wednesday 11:00", "Μπορείτε να ακυρώσετε έως 24 ώρες πριν."]) { const h = fresh(); await say(h, PH, "ερώτηση", { action: "none", reply: ok }); assert.ok(textsTo(PH).join("\n").includes(ok), ok); }
});

for (const [name, fn] of tests.filter(([n]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(n))) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 9).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-04 tests: ${tests.length - failed}/${tests.length} passed\n`);
process.exit(failed ? 1 : 0);
