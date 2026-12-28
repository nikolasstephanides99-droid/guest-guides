// P0-06 cost budget measurements (offline, synthetic) (synthetic data only) (offline: fake D1 on node:sqlite, fake Meta, fake Google, fake AI). Run: npm test
import { readFileSync } from "node:fs";
import { createHmac, generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import * as brain from "../src/brain.js";
import * as db from "../src/db.js";
import * as auth from "../src/auth.js";
import * as gcal from "../src/gcal.js";
import { tsToLocal, strictLocalToTs } from "../src/slots.js";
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


// Counts what one customer message costs: AI calls, D1 statements, Google Calendar requests, WhatsApp sends.
const meter = (f) => {
  const m = { db: 0, google: 0, wa: 0, ai: 0 }; const orig = f.env.DB;
  const DB = { prepare: (q) => { m.db++; return orig.prepare(q); }, batch: (l) => orig.batch(l) };
  return { env: { ...f.env, DB }, m, done: () => { m.google = net.calls.length; m.wa = net.sent.length; m.ai = f.ai.calls; return m; } };
};
const measure = async (name, f, fn) => { net.calls.length = 0; net.sent.length = 0; const a0 = f.ai.calls; const mt = meter(f); await fn(mt.env); const r = mt.done(); r.ai -= a0; console.error(`COST ${name}: db=${r.db} google=${r.google} wa=${r.wa} ai=${r.ai}`); return r; };

test("COST: a normal message / proposal / Yes press / status question stay inside a fixed budget (regression guard)", async () => {
  const f = withCalendar({ confirm_mode: "auto" }); const out = {};
  f.ai.next = J({ reply: "Ανοίγουμε 9-19." });
  out.faq = await measure("FAQ message", f, (env) => brain.onCustomer(env, f.cfg, wh(PH, "Τι ώρα ανοίγετε;", nextId()), "https://bot"));
  const book = await goodBook(f); f.ai.next = J(book);
  out.propose = await measure("book request -> proposal", f, (env) => brain.onCustomer(env, f.cfg, wh(PH, "κλείσε", nextId()), "https://bot"));
  const yesId = proposalButtons(PH).yes;
  out.yes = await measure("Yes press -> booking", f, (env) => brain.onCustomer(env, f.cfg, btn(PH, nextId(), yesId), "https://bot"));
  f.ai.next = J({ reply: "Έχετε ραντεβού." });
  out.status = await measure("status question", f, (env) => brain.onCustomer(env, f.cfg, wh(PH, "τι ραντεβού έχω;", nextId()), "https://bot"));
  out.sensitive = await measure("sensitive message", f, (env) => brain.onCustomer(env, f.cfg, wh(PH2, "Έχω διαβήτη", nextId()), "https://bot"));
  out.dup = await measure("duplicate webhook", f, async (env) => { const m = wh(PH2, "Καλημέρα", "dupcost"); await brain.onCustomer(env, f.cfg, m, "https://bot"); net.calls.length = 0; await brain.onCustomer(env, f.cfg, m, "https://bot"); });
  assert.equal(out.sensitive.ai, 0); assert.equal(out.sensitive.google, 0, "no calendar request for a sensitive message");
  for (const [k, v] of Object.entries(out)) assert.ok(v.ai <= 1, `${k}: at most one AI call`);
  assert.ok(out.faq.google <= 2 && out.status.google <= 2, "calendar requests per informational message");
  assert.equal(out.status.ai + out.status.google, 0, "a status question needs no AI and no calendar request");
  assert.equal(out.propose.google, 1, "proposal reuses the calendar answer of the same message"); assert.ok(out.yes.google <= 2, "Yes press: one availability check + one event");
  const cap = { faq: 14, propose: 19, yes: 17, status: 16, sensitive: 15, dup: 6 }; for (const [k, v] of Object.entries(cap)) assert.ok(out[k].db <= v, `${k}: D1 statements ${out[k].db} > ${v}`);
  assert.equal(out.dup.wa + out.dup.ai + out.dup.google, 0, "a duplicate webhook costs no AI, calendar or WhatsApp request");
});

test("UX: the business page shows WHAT a change request would move, per tenant; no reason, no excerpts", async () => {
  const f = fresh({}, { confirm_mode: "owner" }); const O = await bookConfirmed(f); const N = await askReschedule(f, O, 6);
  const html = await (await business(bizReq(f.cfg, await bizSession(f.env, f.cfg)), f.env, f.cfg, new URL(`https://bot/b/${f.cfg.id}`))).text();
  const oldStart = bk(f.sqlite, O).start; assert.match(html, /Αίτημα αλλαγής/);
  const { human } = await import("../src/slots.js"); assert.ok(html.includes(`Μετακίνηση από: ${human(oldStart, f.cfg.timezone)}`), "original time shown");
  const B = { ...f.cfg, id: "clinic-b" }; const other = await (await business(bizReq(B, await bizSession(f.env, B)), f.env, B, new URL(`https://bot/b/${B.id}`))).text(); assert.ok(!other.includes("Μετακίνηση από"), "tenant isolation");
});

for (const [name, fn] of tests.filter(([n]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(n))) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 9).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-06 tests: ${tests.length - failed}/${tests.length} passed\n`);
process.exit(failed ? 1 : 0);
