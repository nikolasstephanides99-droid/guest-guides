// P0-03 data protection tests (synthetic data only) (offline: fake D1 on node:sqlite, fake Meta, fake Google, fake AI). Run: npm test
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


const allRows = (sqlite) => { // every table, as one string: used to prove that a raw text is stored NOWHERE
  const tables = rows(sqlite, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
  return tables.map((t) => JSON.stringify(rows(sqlite, `SELECT * FROM ${t}`))).join("\n");
};
const outgoing = () => JSON.stringify(net.sent);
const toOwner = () => net.sent.filter((m) => m.to === OWNER);
const fixedMsg = { el: /Δεν αποθηκεύω και δεν προωθώ/, en: /I do not store or forward messages/, ru: /Я не сохраняю и не пересылаю/ };

// Synthetic sensitive messages. `tok` is a distinctive fragment that must never appear in storage / AI payload / owner messages.
const SENSITIVE = [
  ["el", "Έχω διαβήτη και παίρνω ινσουλίνη", "διαβήτη"], ["el", "ΕΧΩ ΔΙΑΒΗΤΗ ΤΥΠΟΥ 2", "ΔΙΑΒΗΤΗ"], ["el", "εχω διαβητη (χωρις τονους)", "διαβητη"], ["el", "Είμαι έγκυος στον 5ο μήνα", "έγκυος"],
  ["el", "Παίρνω αντιβιωτικά και ασπιρίνη", "αντιβιωτικά"], ["el", "πονάει πολύ το δόντι μου", "πονάει"], ["el", "Η διάγνωση του γιατρού ήταν λοίμωξη", "διάγνωση"], ["el", "Έχω αλλεργία στην πενικιλίνη", "αλλεργία"],
  ["el", "Ο αριθμός ταυτότητάς μου είναι ΑΚ 123456", "123456"], ["el", "ΑΜΚΑ 01019012345", "01019012345"], ["el", "Η κάρτα μου 4111 1111 1111 1111 λήγει 12/29", "4111"], ["el", "IBAN CY17 0020 0128 0000 0012 0053 0123", "CY17"],
  ["en", "I have diabetes and take insulin", "diabetes"], ["en", "I AM PREGNANT", "PREGNANT"], ["en", "My toothache is terrible, I took ibuprofen 400 mg", "ibuprofen"], ["en", "my medical history includes asthma", "asthma"],
  ["en", "Passport number: P1234567", "P1234567"], ["en", "card number 5555 5555 5555 4444 cvv 123", "5555"], ["en", "4111111111111111", "4111111111111111"], ["en", "I had surgery last year and take painkillers", "surgery"],
  ["ru", "У меня диабет, принимаю инсулин", "диабет"], ["ru", "Я беременна", "беременна"], ["ru", "У меня болит зуб и температура", "болит"], ["ru", "Номер паспорта 4510 123456", "123456"], ["ru", "Номер карты 4111 1111 1111 1111", "4111"], ["ru", "Принимаю антибиотики", "антибиотики"],
  ["el", "Echo diavitis kai pairno insulin", "diavitis"], ["el", "ponaei to dontia mou poli", "ponaei"], ["el", "eimai egkimos", "egkimos"], ["el", "exo alergia sti penikilini", "alergia"], ["el", "pairno xapia gia tin piesi", "xapia"], ["el", "to prisimo den fevgei", "prisimo"], ["el", "o ariumos tis taftotitas mou einai AK 654321", "654321"],
];
test("SENSITIVE messages (EL/EN/RU/greeklish): not stored, not sent to the AI, not forwarded; fixed reply; safe handoff; duplicate webhook ignored", async () => {
  for (const [lang, text, tok] of SENSITIVE) {
    const f = fresh(); const m = wh(PH, text, "sens-1"); f.ai.next = J({ action: "none", reply: "SHOULD NOT BE USED" });
    await brain.onCustomer(f.env, f.cfg, m, "https://bot");
    await brain.onCustomer(f.env, f.cfg, m, "https://bot"); // duplicate webhook delivery (Meta retry)
    assert.equal(f.ai.calls, 0, `AI not called: ${text}`);
    assert.ok(!allRows(f.sqlite).includes(tok), `raw text stored for: ${text}`);
    assert.ok(!outgoing().includes(tok), `raw text forwarded for: ${text}`);
    const mine = rows(f.sqlite, "SELECT role,text FROM messages WHERE phone=? AND role IN ('user','system')", PH);
    assert.deepEqual(mine.filter((r) => !/redacted|removed/.test(r.text)).length, 0, "only a neutral marker is stored");
    assert.equal(mine.length, 1, "duplicate webhook: one marker row");
    const customerMsgs = textsTo(PH).filter((t) => !/ψηφιακός βοηθός|AI assistant|AI-ассистент|AI\)/.test(t));
    assert.equal(customerMsgs.length, 1, `exactly one fixed reply (${text})`);
    assert.match(customerMsgs[0], fixedMsg[lang === "el" && /^[a-z0-9 ]+$/i.test(text) && !/[Ͱ-Ͽ]/.test(text) ? "en" : lang], text);
    const o = toOwner(); assert.equal(o.length, 1, "one handoff notice");
    assert.match(o[0].text.body, new RegExp(`wa\\.me/${PH}`)); assert.match(o[0].text.body, /ΔΕΝ αποθηκεύτηκε/);
    assert.ok(!o[0].text.body.includes(tok), "owner sees no excerpt");
    assert.ok((await db.getContact(f.env.DB, f.cfg.id, PH)).paused, "conversation handed to a human");
    assert.equal(bookings(f.sqlite).length + proposals(f.sqlite).length, 0);
  }
});

test("FALSE POSITIVES: ordinary booking messages are NOT treated as sensitive (and variants of sensitive ones still are)", async () => {
  const ok = ["Θέλω ραντεβού για καθαρισμό αύριο το πρωί", "Hello, I would like to book a cleaning on Tuesday at 10:00", "Хочу записаться на чистку в среду", "thelo rantevou gia katharismo avrio", "Μαρία Παπαδοπούλου", "Ναι, ευχαριστώ", "Τι ώρα ανοίγετε;", "What is the price of whitening?", "Can I pay by card at the clinic?", "My number is 35799123456", "Please move my appointment to Friday", "Θέλω να αλλάξω το ραντεβού μου", "2026-12-29T09:00"];
  for (const text of ok) { const f = fresh(); f.ai.next = J({ action: "none", reply: "Φυσικά." }); await brain.onCustomer(f.env, f.cfg, wh(PH, text, "fp-1"), "https://bot"); assert.equal(f.ai.calls, 1, `forwarded to the AI: ${text}`); assert.ok(allRows(f.sqlite).includes(text.slice(0, 12)), "normal text is stored as before"); }
  assert.ok(brain.validName("Μαρία"));
});

test("KNOWN LIMITATION (documented, not a guarantee): wording the keyword/pattern filter does not know is NOT detected", async () => {
  const escapes = ["d i a b e t e s", "my condition that starts with D and is about sugar", "τα ξέρετε εσείς, το γνωστό μου θέμα με το αίμα της ζάχαρης", "ΙΝΣΟΥΛ1ΝΗ", "the stuff I take every morning, 5 mg of the white one"];
  const { isSensitive } = await import("../src/privacy.js"); const missed = escapes.filter((t) => !isSensitive(t));
  assert.ok(missed.length >= 3, "the filter is best-effort: these variants are known to escape: " + JSON.stringify(missed));
});

test("OLD sensitive history (stored before P0-03): never reaches the AI unmasked; no phone / WhatsApp ids / e-mails / links in the AI payload; short window", async () => {
  const f = fresh(); const { sqlite } = f; const t0 = Date.now() - 1000;
  const ins = (role, text, i) => sqlite.prepare("INSERT INTO messages (client,phone,role,text,wa_id,ts) VALUES (?,?,?,?,?,?)").run(f.cfg.id, PH, role, text, "wamid.OLD" + i, t0 + i);
  ins("user", "Έχω διαβήτη και παίρνω ινσουλίνη", 1); ins("bot", "Ευχαριστώ που μου είπατε ότι έχετε διαβήτη.", 2); ins("user", "κάρτα 4111 1111 1111 1111", 3);
  ins("user", "στείλτε στο maria.secret@example.com ή στο 99123456 ή https://evil.example/x", 4); ins("user", "Έχω πονόδοντο", 5); ins("user", "Θέλω ραντεβού για καθαρισμό", 6);
  f.ai.next = J({ action: "none", reply: "Φυσικά, ποια ώρα;" });
  await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "h-1"), "https://bot");
  assert.equal(f.ai.calls, 1);
  const payload = JSON.stringify(f.ai.last);
  for (const bad of ["διαβήτη", "ινσουλίνη", "4111", "maria.secret", "99123456", "evil.example", "πονόδοντο"]) assert.ok(!payload.includes(bad), `AI payload contains: ${bad}`);
  assert.ok(payload.includes("καθαρισμό"), "harmless history is kept");
  assert.ok(!payload.includes(PH) && !payload.includes("wamid"), "no phone number / WhatsApp id in the AI payload");
  assert.ok(f.ai.last.filter((m) => m.role !== "system").length <= 8, "history window is short for high-privacy businesses");
});

test("HANDOFF: a normal handoff gives the owner only the contact and a wa.me link: no preview, no excerpt, no credential; tenant isolation", async () => {
  const f = fresh(); const secret = "unicorn-token-7781 θέλω κάτι ιδιαίτερο";
  f.ai.next = J({ action: "handoff", reply: "Ένας συνάδελφος θα σας απαντήσει." });
  await brain.onCustomer(f.env, f.cfg, wh(PH, secret, "ho-1"), "https://bot");
  const o = toOwner(); assert.equal(o.length, 1);
  assert.ok(!JSON.stringify(o).includes("unicorn") && !JSON.stringify(o).includes("ιδιαίτερο"), "no excerpt of the customer's text");
  assert.match(o[0].text.body, new RegExp(`wa\\.me/${PH}`)); assert.doesNotMatch(o[0].text.body, /«|»/);
  assert.ok(!/session|token=|key=|cookie/i.test(o[0].text.body), "no credential in the notification");
  // the human-keyword path and the error path too
  const g = fresh(); await brain.onCustomer(g.env, g.cfg, wh(PH, "human", "ho-2"), "https://bot"); assert.ok(!JSON.stringify(toOwner()).includes('"human"')); assert.match(toOwner()[0].text.body, /wa\.me/);
  logs.length = 0; const h = fresh(); h.ai.err = new Error("provider failed for +35799111111 with text unicorn-token-9"); await brain.onCustomer(h.env, h.cfg, wh(PH, "unicorn-token-9 hi", "ho-3"), "https://bot");
  assert.ok(!JSON.stringify(toOwner()).includes("unicorn")); assert.ok(!logs.join("\n").includes("unicorn") && !logs.join("\n").includes("35799111111"), "no personal data in error logs");
  // another business's owner is never notified
  const A = fresh(); const B = { ...A.cfg, id: "clinic-b", owner_phone: "35799000002" };
  A.ai.next = J({ action: "none", reply: "ok" }); await brain.onCustomer(A.env, B, wh(PH, "Έχω διαβήτη", "iso-1"), "https://bot");
  assert.equal(net.sent.filter((m) => m.to === OWNER).length, 0, "tenant A's owner is not told about tenant B's customer");
  assert.equal(net.sent.filter((m) => m.to === "35799000002").length, 1);
  assert.equal(rows(A.sqlite, "SELECT * FROM messages WHERE client='dental-sample'").length, 0);
  assert.equal(rows(A.sqlite, "SELECT * FROM contacts WHERE client='dental-sample' AND paused>0").length, 0, "A's customer state untouched");
});

test("MODEL OUTPUT: medical / ID / card details produced by the model are never forwarded or stored; the business's own wording is allowed; structured fields are checked", async () => {
  for (const reply of ["Λυπάμαι που έχετε διαβήτη, να έρθετε αύριο.", "Your card 4111 1111 1111 1111 was noted.", "I noted your ID number AK 123456.", "Вы упомянули диабет, понял."]) {
    const f = fresh(); f.ai.next = J({ action: "none", reply });
    await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "mo-1"), "https://bot");
    assert.ok(!outgoing().includes(reply.slice(0, 20)), reply); assert.ok(!allRows(f.sqlite).includes(reply.slice(0, 20)), "bot row stores no sensitive reply");
    assert.match(textsTo(PH).at(-1), /Δεν αποθηκεύω και δεν προωθώ|I do not store or forward|Я не сохраняю и не пересылаю/); assert.ok((await db.getContact(f.env.DB, f.cfg.id, PH)).paused);
  }
  { const f = fresh({}, {}); f.cfg.faq = [{ q: "Εγκυμονούσες;", a: "Οι έγκυες να μας καλούν πρώτα." }];
    f.ai.next = J({ action: "none", reply: "Οι έγκυες να μας καλούν πρώτα." }); await brain.onCustomer(f.env, f.cfg, wh(PH, "τι ισχύει για εγκύους", "mo-2"), "https://bot"); }
  // structured fields: health words in "name" never create a proposal, nothing is stored in contacts
  for (const name of ["Διαβήτης Τύπου", "Cancer Patient", "Ινσουλίνη Κ"]) {
    const f = fresh(); await say(f, PH, "κλείσε", await goodBook(f, { name }));
    assert.equal(proposals(f.sqlite).length + bookings(f.sqlite).length, 0, name); assert.ok(!allRows(f.sqlite).includes(name.split(" ")[0]), name); assert.match(lastTo(PH), /ονοματεπώνυμ/);
  }
});

test("REASON (E2): no free-text reason is asked, stored, shown, notified or written to the calendar for new bookings; old rows stay readable but are not displayed", async () => {
  const f = withCalendar({ confirm_mode: "auto" }); const { sqlite } = f;
  await say(f, PH, "κλείσε", await goodBook(f, { reason: "πονόδοντος και αντιβίωση" }));
  await press(f, PH, proposalButtons(PH).yes);
  const [b] = bookings(sqlite); assert.equal(b.reason, "", "nothing collected");
  assert.ok(!/"reason"/.test(JSON.stringify(f.ai.last)), "the AI prompt / output schema has no reason field");
  assert.ok(!allRows(sqlite).includes("πονόδοντος"), "model-supplied reason stored nowhere");
  assert.ok(!outgoing().includes("πονόδοντος") && !outgoing().includes("Λόγος"), "no reason in WhatsApp notifications");
  const ev = net.calls.filter((c) => c.method === "POST" && c.url.includes("/events")); assert.equal(ev.length, 1);
  assert.ok(!JSON.stringify(ev[0].body).includes("πονόδοντος") && !/reason|Λόγος/i.test(ev[0].body.description), "calendar description has no reason"); assert.match(ev[0].body.description, /Τηλ: \+/);
  // an OLD booking with a stored reason: schema compatible, not displayed on the business page, not sent anywhere
  sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,gcal_id,created) VALUES ('old-r',?,?,?,?,?,?,?,'confirmed',NULL,?)").run(f.cfg.id, PH2, "Παλιά Κράτηση", "cleaning", "OLD-REASON-TEXT", Date.now() + 9 * 864e5, Date.now() + 9 * 864e5 + 3600e3, Date.now());
  const token = await bizSession(f.env, f.cfg);
  const page = await business(bizReq(f.cfg, token), f.env, f.cfg, new URL("https://bot/b/" + f.cfg.id));
  const html = await page.text(); assert.ok(html.includes("Παλιά Κράτηση"), "old booking still listed"); assert.ok(!html.includes("OLD-REASON-TEXT"), "reason not displayed");
});

test("LOGS: errors never put message text, phone numbers or e-mails in the log lines; stacks are not logged", async () => {
  logs.length = 0;
  const f = fresh(); f.ai.err = new Error("upstream said: customer +35799111111 wrote 'secret-medical-note' mail a.b@c.com");
  await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "lg-1"), "https://bot");
  net.wa = () => new Response(JSON.stringify({ error: { code: 131026, message: "Message undeliverable to +35799111111 'secret-medical-note'" } }), { status: 400 });
  await brain.onCustomer(f.env, f.cfg, wh(PH2, "Καλημέρα", "lg-2"), "https://bot").catch(() => {});
  const all = logs.join("\n");
  for (const bad of ["35799111111", "secret-medical-note", "a.b@c.com", "    at "]) assert.ok(!all.includes(bad), `log contains: ${bad}`);
  assert.ok(all.length > 0, "errors are still logged (without the personal data)");
});

test("CORRECTIONS and contact data in the AI prompt are minimised", async () => {
  const f = fresh(); await db.addCorrection(f.env.DB, f.cfg.id, "Πώς πληρώνω;", "Στείλτε IBAN CY17 0020 0128 0000 0012 0053 0123 στο email owner@clinic.example ή καλέστε 99123456.");
  await db.addCorrection(f.env.DB, f.cfg.id, "Χρεώσεις;", "Η λεύκανση κοστίζει 120 ευρώ, πληροφορίες στο owner@clinic.example και https://clinic.example/prices.");
  f.ai.next = J({ action: "none", reply: "Φυσικά." }); await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "co-1"), "https://bot");
  const sys = JSON.stringify(f.ai.last);
  assert.ok(!sys.includes("CY17") && !sys.includes("Πώς πληρώνω"), "a correction containing a payment number is dropped");
  assert.ok(sys.includes("λεύκανση κοστίζει 120") && !sys.includes("owner@clinic.example") && !sys.includes("99123456") && !sys.includes("clinic.example/prices"), "harmless correction kept, personal numbers / e-mails / links masked");
  assert.ok(!sys.includes(PH));
});

test("LONG free text (safe-by-default for high-privacy businesses): not stored, not sent to the AI; 'standard' businesses are unchanged", async () => {
  const long = "Θέλω ραντεβού. " + "και πολλά ακόμη λόγια χωρίς τέλος ".repeat(20);
  const f = fresh(); f.ai.next = J({ action: "none", reply: "ok" }); await brain.onCustomer(f.env, f.cfg, wh(PH, long, "ln-1"), "https://bot");
  assert.equal(f.ai.calls, 0); assert.ok(!allRows(f.sqlite).includes("πολλά ακόμη")); assert.match(lastTo(PH), /πολύ μεγάλο/);
  const g = fresh({}, { privacy_level: "standard" }); g.ai.next = J({ action: "none", reply: "ok" }); await brain.onCustomer(g.env, g.cfg, wh(PH, long, "ln-2"), "https://bot"); assert.equal(g.ai.calls, 1);
});

test("RATE LIMITS and handoff state survive: sensitive messages count towards the per-phone limit; a paused chat stays quiet but nothing sensitive is stored", async () => {
  const f = fresh(); await brain.onCustomer(f.env, f.cfg, wh(PH, "Έχω διαβήτη", "rl-0"), "https://bot");
  const n = net.sent.length;
  await brain.onCustomer(f.env, f.cfg, wh(PH, "Έχω καρκίνο", "rl-1"), "https://bot"); // paused by the human handoff
  assert.equal(net.sent.length, n, "a human is handling it: no bot reply"); assert.ok(!allRows(f.sqlite).includes("καρκίνο"));
  const g = fresh(); for (let i = 0; i < 20; i++) await brain.onCustomer(g.env, g.cfg, wh(PH2, "Έχω διαβήτη " + i, "rl-g" + i), "https://bot");
  assert.ok(rows(g.sqlite, "SELECT * FROM rate").length > 0, "the rate counter ran for flagged messages too");
});

test("RETENTION (per business): expired data is removed per tenant; another business's booking does not keep a contact alive; bad settings never wipe or keep everything", async () => {
  const f = fresh(); const { sqlite, env } = f; const old = Date.now() - 40 * 864e5, recent = Date.now() - 2 * 864e5;
  const msg = (client, phone, ts, text) => sqlite.prepare("INSERT INTO messages (client,phone,role,text,wa_id,ts) VALUES (?,?,?,?,?,?)").run(client, phone, "user", text, "w" + Math.random(), ts);
  msg("dental-sample", PH, old, "OLD-A"); msg("dental-sample", PH, recent, "NEW-A"); msg("clinic-b", PH, old, "OLD-B"); msg("clinic-b", PH, recent, "NEW-B");
  const contact = (client, phone, last) => sqlite.prepare("INSERT INTO contacts (client,phone,name,lang,paused,last_in) VALUES (?,?,?,?,0,?)").run(client, phone, "N", "el", last);
  contact("dental-sample", PH, old); contact("clinic-b", PH, old); contact("dental-sample", PH2, old);
  // clinic-b still has a live booking for PH: only clinic-b's contact may survive
  sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,created) VALUES ('bB','clinic-b',?, 'n','cleaning','',?,?,'confirmed',?)").run(PH, Date.now() + 864e5, Date.now() + 864e5 + 3600e3, Date.now());
  sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,created) VALUES ('oldA','dental-sample',?, 'n','cleaning','OLD',?,?,'confirmed',?)").run(PH2, old, old + 3600e3, old);
  sqlite.prepare("INSERT INTO deliveries (client,phone,kind,ref,wa_id,status,error,ts) VALUES ('dental-sample',?,'x','r','w1','sent',NULL,?)").run(PH, old);
  await db.createProposal(env.DB, { client: "dental-sample", phone: PH2, type: "book", service: "cleaning", name: "Μαρία", start: 1, end: 2 }, old);
  await db.purge(env.DB, 30);
  assert.deepEqual(rows(sqlite, "SELECT text FROM messages ORDER BY text").map((r) => r.text), ["NEW-A", "NEW-B"], "only expired messages removed, both tenants");
  assert.deepEqual(rows(sqlite, "SELECT client,phone FROM contacts ORDER BY client,phone").map((r) => `${r.client}:${r.phone}`), [`clinic-b:${PH}`], "A's contacts removed even though B has a booking with the same phone");
  assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE id='oldA'").length, 0); assert.equal(rows(sqlite, "SELECT * FROM bookings WHERE id='bB'").length, 1);
  assert.equal(rows(sqlite, "SELECT * FROM deliveries").length, 0); assert.equal(proposals(sqlite).length, 0);
  // invalid RETENTION_DAYS values fall back to 30 days (neither "delete everything" nor "keep forever")
  for (const bad of ["abc", "-5", "0", "", undefined, NaN]) {
    msg("dental-sample", PH, recent, "KEEP-" + String(bad)); msg("dental-sample", PH, old, "DROP-" + String(bad));
    await brain.hourly({ ...env, RETENTION_DAYS: bad }, [f.cfg]);
    const t = rows(sqlite, "SELECT text FROM messages").map((r) => r.text);
    assert.ok(t.includes("KEEP-" + String(bad)) && !t.includes("DROP-" + String(bad)), `RETENTION_DAYS=${bad}`);
  }
});

test("NORMAL flows still work: booking via proposal, owner approval, reschedule; summaries and notifications carry no reason and no excerpts", async () => {
  const f = fresh(); const { sqlite } = f;
  await say(f, PH, "θέλω ραντεβού", await goodBook(f)); await press(f, PH, proposalButtons(PH).yes);
  const A = bookings(sqlite)[0].id; await owner(f, "ok", A); assert.equal(bk(sqlite, A).status, "confirmed");
  await say(f, PH, "αλλαγή", { action: "reschedule", booking_id: A, slot: await slotAt(f.env, f.cfg, 6), service: "cleaning", name: "Μαρία Π." });
  await press(f, PH, proposalButtons(PH).yes); const B = bookings(sqlite).find((b) => b.id !== A).id; await owner(f, "ok", B);
  assert.deepEqual([bk(sqlite, A).status, bk(sqlite, B).status], ["cancelled", "confirmed"]);
  assert.ok(!/Λόγος/.test(outgoing()));
});


test("CORRECTIONS (real admin path): sensitive corrections are refused before storage; legacy sensitive rows never reach the AI; clean corrections work and stay inside their business", async () => {
  const f = fresh(); const { sqlite, env } = f; const adm = await auth.issue(env, auth.ADMIN_SCOPE, 600);
  const post = (body) => admin(new Request(`https://bot/admin/${f.cfg.id}`, { method: "POST", headers: { cookie: "vadm=" + adm, origin: "https://bot" }, body: new URLSearchParams(body) }), env, [f.cfg], new URL(`https://bot/admin/${f.cfg.id}`));
  for (const [q, a] of [["Ποιος είναι ο Aurora;", "Synthetic Patient Aurora has diabetes"], ["x", "Η κάρτα 4111 1111 1111 1111"], ["Ο Aurora", "έχει ΑΜΚΑ 01019012345"], ["ασθενής", "παίρνει ινσουλίνη"]]) {
    const r = await post({ act: "fix", q, a }); assert.match(r.headers.get("location") || "", /fix=rejected/);
  }
  assert.equal(rows(sqlite, "SELECT * FROM corrections").length, 0, "nothing sensitive stored");
  const ok = await post({ act: "fix", q: "Πόσο κοστίζει η λεύκανση;", a: "Η λεύκανση κοστίζει 120 ευρώ." }); assert.doesNotMatch(ok.headers.get("location") || "", /rejected/);
  const page = await (await admin(new Request(`https://bot/admin/${f.cfg.id}`, { headers: { cookie: "vadm=" + adm } }), env, [f.cfg], new URL(`https://bot/admin/${f.cfg.id}?fix=rejected`))).text(); assert.match(page, /ΔΕΝ αποθηκεύτηκε/);
  // a legacy row stored before P0-03
  sqlite.prepare("INSERT INTO corrections (client,question,answer,ts) VALUES (?,?,?,?)").run(f.cfg.id, "Aurora;", "Synthetic Patient Aurora has diabetes", Date.now());
  const B = { ...f.cfg, id: "clinic-b" }; await db.addCorrection(env.DB, "clinic-b", "Ωράριο B;", "Ανοίγουμε στις 9 (CLINIC-B-ONLY).");
  for (const [cfg, ph, id] of [[f.cfg, PH, "c1"], [f.cfg, PH2, "c2"], [B, PH, "c3"]]) {
    f.ai.next = J({ reply: "ok" }); await brain.onCustomer(env, cfg, wh(ph, "Καλημέρα", id), "https://bot");
    const sys = JSON.stringify(f.ai.last);
    assert.ok(!sys.includes("Aurora") && !sys.includes("diabetes"), "legacy sensitive correction not in the AI prompt");
    assert.equal(sys.includes("λεύκανση κοστίζει 120"), cfg === f.cfg, "clean correction only for its own business");
    assert.equal(sys.includes("CLINIC-B-ONLY"), cfg === B, "no cross-tenant corrections");
  }
});

test("MODEL OUTPUT guard: a sensitive reply stops EVERY action (no proposal, booking, cancellation, reschedule) and hands off; approved FAQ text verbatim still works", async () => {
  const cases = (f, bid) => [{ action: "book", slot: null }, { action: "cancel", booking_id: bid }, { action: "reschedule", booking_id: bid }, { action: "handoff" }, { action: "none" }];
  for (const idx of [0, 1, 2, 3, 4]) {
    const f = fresh(); f.cfg.faq = [{ q: "Έγκυες;", a: "Οι έγκυες να μας καλούν πρώτα." }];
    sqlitePut(f);
    const base = await goodBook(f); const act = cases(f, "keep-1")[idx];
    f.ai.next = J({ ...base, ...act, reply: "Λυπάμαι για τον διαβήτη σας. Οι έγκυες να μας καλούν." });
    await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "mg-" + idx), "https://bot");
    assert.equal(proposals(f.sqlite).length, 0, act.action + ": no proposal"); assert.equal(bookings(f.sqlite).filter((b) => b.id !== "keep-1").length, 0);
    assert.equal(bk(f.sqlite, "keep-1").status, "confirmed", act.action + ": booking untouched");
    assert.ok(!outgoing().includes("διαβήτη") && !allRows(f.sqlite).includes("διαβήτη"), act.action);
    assert.equal(toOwner().length, 1, act.action + ": safe handoff"); assert.doesNotMatch(toOwner()[0].text.body, /διαβήτη|«/);
    assert.match(textsTo(PH).at(-1), /Δεν αποθηκεύω και δεν προωθώ/);
  }
  // personalised claim that only shares a word with the FAQ is refused; the verbatim approved answer passes
  const g = fresh(); g.cfg.faq = [{ q: "Έγκυες;", a: "Οι έγκυες να μας καλούν πρώτα." }];
  g.ai.next = J({ reply: "Επειδή είστε έγκυος, η διάγνωσή σας απαιτεί προσοχή." }); await brain.onCustomer(g.env, g.cfg, wh(PH, "τι ισχύει;", "mg-p"), "https://bot");
  assert.ok(!outgoing().includes("διάγνωσή")); assert.equal(toOwner().length, 1);
  const h = fresh(); h.cfg.faq = g.cfg.faq; h.ai.next = J({ reply: "Οι έγκυες να μας καλούν πρώτα." }); await brain.onCustomer(h.env, h.cfg, wh(PH, "τι ισχύει;", "mg-v"), "https://bot");
  assert.ok(textsTo(PH).some((x) => x.includes("Οι έγκυες να μας καλούν πρώτα."))); assert.equal(toOwner().length, 0);
});
const sqlitePut = (f) => f.sqlite.prepare("INSERT INTO bookings (id,client,phone,name,service,reason,start,end,status,created) VALUES ('keep-1',?,?,'Μαρία Π.','cleaning','',?,?,'confirmed',?)").run(f.cfg.id, PH, Date.now() + 30 * 864e5, Date.now() + 30 * 864e5 + 3600e3, Date.now());

test("LOGS: no raw error text from provider / database / calendar / WhatsApp, whatever its prefix; no credentials, no payload echoes", async () => {
  const bad = ["Synthetic Patient Aurora has diabetes", "35799111111", SECRETS[2], "a.b@c.com", "Bearer abc"];
  const errs = [new Error("Calendar Synthetic Patient Aurora has diabetes 35799111111"), new Error("Google 403: Synthetic Patient Aurora has diabetes " + SECRETS[2]), new Error("UNIQUE constraint failed: messages.text='Synthetic Patient Aurora has diabetes'"), new Error("D1_ERROR: a.b@c.com Bearer abc"), Object.assign(new Error("x"), { name: "Synthetic Patient Aurora has diabetes", code: "Synthetic Patient Aurora has diabetes", status: 500 }), "Synthetic Patient Aurora has diabetes", { message: "35799111111" }];
  for (const e of errs) { logs.length = 0; const f = fresh(); f.ai.err = e; await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "lg-x" + Math.random()), "https://bot"); const all = logs.join("\n"); assert.ok(all.length > 0); for (const b of bad) assert.ok(!all.includes(b), `log contains ${b} for ${String(e?.message ?? e).slice(0, 30)}`); assert.ok(!/    at /.test(all)); }
  // WhatsApp send failure whose API payload echoes the customer's text
  logs.length = 0; const f = fresh(); net.wa = () => new Response(JSON.stringify({ error: { code: 131026, message: "undeliverable Synthetic Patient Aurora has diabetes to +35799111111", error_data: { details: "a.b@c.com" } } }), { status: 400 });
  await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "lg-wa"), "https://bot").catch(() => {}); const all = logs.join("\n");
  assert.ok(/WA send failed/.test(all) && /131026/.test(all)); for (const b of bad) assert.ok(!all.includes(b), "WA log contains " + b);
  assert.ok(!all.includes(SECRETS[0]) && !all.includes(SECRETS[1]) && !all.includes(SECRETS[3]));
});

test("EMERGENCY (EL/EN/RU/greeklish): fixed emergency notice (112, no diagnosis, no promised reply time) BEFORE the sensitive handoff; nothing stored, nothing sent to the AI, nothing forwarded", async () => {
  const E = [["en", "I have heavy bleeding", "bleeding"], ["en", "I can't breathe, my face is swelling", "breathe"], ["el", "Έχω έντονη αιμορραγία και δεν μπορώ να αναπνεύσω", "αιμορραγία"], ["el", "δυσκολία στην αναπνοή", "αναπνοή"], ["ru", "У меня сильное кровотечение", "кровотечение"], ["ru", "Мне трудно дышать", "дышать"], ["el", "pola aima, den mporo na anapneo", "aima"]];
  for (const [lang, text0, tok] of E) { const text = text0 + " zq9";
    const f = fresh(); await brain.onCustomer(f.env, f.cfg, wh(PH, text, "em-1"), "https://bot"); await brain.onCustomer(f.env, f.cfg, wh(PH, text, "em-1"), "https://bot");
    assert.equal(f.ai.calls, 0); assert.ok(!allRows(f.sqlite).includes(text) && !outgoing().includes(text) , text);
    const msgs = textsTo(PH).filter((x) => !/ψηφιακός βοηθός|AI assistant|AI-ассистент|AI\)/.test(x)); assert.equal(msgs.length, 2, text);
    assert.match(msgs[0], /112/); assert.match(msgs[1], /Δεν αποθηκεύω και δεν προωθώ|I do not store or forward|Я не сохраняю и не пересылаю/);
    assert.doesNotMatch(msgs.join(" "), /σύντομα|immediately|soon|σε λίγο|сразу|скоро|διάγνωση|diagnos/i);
    assert.equal(toOwner().length, 1); assert.match(toOwner()[0].text.body, /επείγον/); assert.ok(!toOwner()[0].text.body.includes(tok)); assert.ok((await db.getContact(f.env.DB, f.cfg.id, PH)).paused);
  }
  const g = fresh(); await brain.onCustomer(g.env, g.cfg, wh(PH, "Έχω διαβήτη", "em-2"), "https://bot"); assert.ok(!textsTo(PH).some((x) => /112/.test(x)), "no emergency notice for a non-emergency sensitive message");
});


test("EMERGENCY while PAUSED or RATE-LIMITED: fixed notice still sent, bounded (3 per 10 min), deduplicated, no AI, nothing stored raw, no human-reply promise", async () => {
  const f = fresh(); await db.upsertContact(f.env.DB, f.cfg.id, PH, { paused: Date.now() });
  const say = (txt, id) => brain.onCustomer(f.env, f.cfg, wh(PH, txt, id), "https://bot");
  await say("I have heavy bleeding zq1", "ep-1"); await say("I have heavy bleeding zq1", "ep-1"); // duplicate webhook
  assert.equal(textsTo(PH).filter((x) => /112/.test(x)).length, 1, "notice once, duplicate ignored"); assert.equal(f.ai.calls, 0);
  assert.ok(!allRows(f.sqlite).includes("zq1") && !outgoing().includes("zq1")); assert.equal(toOwner().length, 0, "paused: owner already has the chat, no new forward");
  assert.doesNotMatch(textsTo(PH).join(" "), /σύντομα|soon|immediately/i);
  for (let i = 2; i < 8; i++) await say("heavy bleeding " + i, "ep-" + i); // bounded
  assert.equal(textsTo(PH).filter((x) => /112/.test(x)).length, 3, "anti-spam bound");
  // a non-emergency message while paused stays silent
  await say("Θέλω ραντεβού", "ep-n"); assert.equal(textsTo(PH).filter((x) => /112/.test(x)).length, 3); assert.equal(f.ai.calls, 0);
  // rate-limited (not paused): the notice is still sent
  const g = fresh(); for (let i = 0; i < 16; i++) { g.ai.next = J({ reply: "ok" }); await brain.onCustomer(g.env, g.cfg, wh(PH2, "Καλημέρα " + i, "rl-e" + i), "https://bot"); }
  await brain.onCustomer(g.env, g.cfg, wh(PH2, "δυσκολία στην αναπνοή", "rl-em"), "https://bot");
  assert.ok(textsTo(PH2).some((x) => /112/.test(x)), "rate-limited chat still gets the emergency notice");
});

test("LOGS allowlist: arbitrary error codes / names / status values are never logged", async () => {
  const { safeErr } = await import("../src/privacy.js");
  assert.equal(safeErr(Object.assign(new Error("x"), { code: "SYNTHETIC_TOKEN_ABC" })), "Error");
  assert.equal(safeErr(Object.assign(new Error("x"), { code: "SQLITE_CONSTRAINT", name: "TypeError" })), "TypeError (SQLITE_CONSTRAINT)");
  assert.equal(safeErr(Object.assign(new Error("x"), { status: 503 })), "Error (503)");
  for (const bad of [{ status: "SYNTHETIC_TOKEN_ABC" }, { status: 99999 }, { code: 12.5 }, { code: "ECONNRESET_ABC" }, { name: "SYNTHETIC_NAME" }]) assert.doesNotMatch(safeErr(Object.assign(new Error("m"), bad)), /SYNTHETIC|99999|12\.5|_ABC/);
  logs.length = 0; const f = fresh(); f.ai.err = Object.assign(new Error("m"), { code: "SYNTHETIC_TOKEN_ABC", name: "SYNTHETIC_NAME" });
  await brain.onCustomer(f.env, f.cfg, wh(PH, "Καλημέρα", "lg-c"), "https://bot"); assert.ok(logs.length && !logs.join("\n").includes("SYNTHETIC"));
});

for (const [name, fn] of tests.filter(([n]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(n))) {
  try { await fn(); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ ${name}\n    ${String(e.stack || e).split("\n").slice(0, 9).join("\n    ")}\n`); }
}
process.stdout.write(`\nP0-03 tests: ${tests.length - failed}/${tests.length} passed\n`);
process.exit(failed ? 1 : 0);
