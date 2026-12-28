// Offline test: fake D1 (node:sqlite), fake WhatsApp + AI. Run: npm test
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import * as brain from "../src/brain.js";
import * as db from "../src/db.js";
import { freeSlots, localToTs, tsToLocal } from "../src/slots.js";
import { parseWebhook } from "../src/wa.js";
import { parseJSON } from "../src/ai.js";

const sqlite = new DatabaseSync(":memory:");
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
  all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
});
const DB = { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };

const sent = [];
let waCount = 0;
globalThis.fetch = async (url, opt) => { sent.push(JSON.parse(opt.body)); return new Response(`{"messages":[{"id":"wamid.${++waCount}"}]}`); };
let nextAI = null;
const env = { DB, ADMIN_KEY: "k", WA_TOKEN: "t", AI_MODEL: "m", AI: { run: async () => ({ response: nextAI }) } };
const cfg = { ...JSON.parse(readFileSync(new URL("../clients/dental-sample.json", import.meta.url))), wa_phone_id: "PID", owner_phone: "35799000000" };
const tz = cfg.timezone;

// slots: DST-safe conversion, opening hours respected
assert.equal(tsToLocal(localToTs("2026-12-02T10:00", tz), tz), "2026-12-02T10:00");
assert.equal(tsToLocal(localToTs("2026-07-02T10:00", tz), tz), "2026-07-02T10:00");
const mon = localToTs("2026-11-30T08:00", tz);
const s = freeSlots(cfg, [], mon);
assert.equal(tsToLocal(s[0], tz), "2026-11-30T11:00"); // 3h notice
assert.ok(!s.some((x) => tsToLocal(x, tz).startsWith("2026-12-05"))); // Saturday closed
assert.ok(!s.some((x) => tsToLocal(x, tz).startsWith("2026-12-25"))); // closed date
assert.ok(s.every((x) => { const t = tsToLocal(x, tz).slice(11); return (t >= "09:00" && t < "13:00") || (t >= "16:00" && t < "19:00"); }));
assert.deepEqual(parseJSON('Sure:\n```json\n{"reply":"hi","action":"none"}\n```').reply, "hi");
assert.equal(parseJSON("plain text").reply, "plain text");

await db.init(DB);
const wh = (from, text, id, button) => parseWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "PID" }, messages: [button
  ? { from, id, type: "interactive", interactive: { button_reply: { id: button, title: "ok" } } }
  : { from, id, type: "text", text: { body: text } }] } }] }] })[0];

// 1) first message gets AI disclosure
nextAI = JSON.stringify({ reply: "Τι υπηρεσία θέλετε;", action: "none", lang: "el" });
await brain.onCustomer(env, cfg, wh("35799111111", "Γεια, θέλω ραντεβού", "w1"), "https://bot");
assert.match(sent.at(-1).text.body, /ψηφιακός βοηθός \(AI\)/);

// duplicate webhook ignored
const n = sent.length;
await brain.onCustomer(env, cfg, wh("35799111111", "Γεια, θέλω ραντεβού", "w1"), "https://bot");
assert.equal(sent.length, n);

// 2) booking a free slot -> pending + owner gets buttons
const slot = tsToLocal((await brain.availability(env, cfg, 60))[0], tz);
nextAI = JSON.stringify({ reply: "Στέλνω το αίτημα.", action: "book", slot, service: "cleaning", name: "Μαρία Π.", reason: "καθαρισμός", lang: "el" });
await brain.onCustomer(env, cfg, wh("35799111111", "Ναι, " + slot, "w2"), "https://bot");
// P0-01: nothing is booked yet; the customer gets a summary with Yes/No buttons and presses Yes
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM bookings").get().n, 0, "no booking before the customer confirms");
const prop = sent.filter((m) => m.to === "35799111111" && m.type === "interactive").at(-1);
assert.ok(prop, "proposal with buttons sent");
await brain.onCustomer(env, cfg, wh("35799111111", "", "w2b", prop.interactive.action.buttons[0].reply.id), "https://bot");
const owner = sent.find((m) => m.to === cfg.owner_phone && m.type === "interactive");
assert.ok(owner, "owner notified");
const bid = owner.interactive.action.buttons[0].reply.id.split(":")[1];
assert.equal((await db.getBooking(DB, bid)).status, "pending");
assert.match(sent.at(-1).text.body, /επιβεβαιώσουμε/);

// same slot now taken -> bot lists other times instead
nextAI = JSON.stringify({ reply: "ok", action: "book", slot, service: "cleaning", name: "Νίκος", lang: "el" });
await brain.onCustomer(env, cfg, wh("35799222222", "θέλω " + slot, "w3"), "https://bot");
assert.match(sent.at(-1).text.body, /δεν είναι πλέον ελεύθερη/);

// 3) owner taps confirm -> customer told
await brain.onOwner(env, cfg, wh(cfg.owner_phone, "", "w4", "ok:" + bid), "https://bot");
assert.equal((await db.getBooking(DB, bid)).status, "confirmed");
assert.ok(sent.some((m) => m.to === "35799111111" && /επιβεβαιώθηκε/.test(m.text?.body || "")));

// 4) handoff pauses the bot
nextAI = JSON.stringify({ reply: "", action: "handoff", lang: "ru" });
await brain.onCustomer(env, cfg, wh("35799333333", "Хочу поговорить с человеком", "w5"), "https://bot");
const before = sent.length;
nextAI = JSON.stringify({ reply: "should not send", action: "none" });
await brain.onCustomer(env, cfg, wh("35799333333", "алло?", "w6"), "https://bot");
assert.equal(sent.length, before, "paused");

// 5) cancel by customer
nextAI = JSON.stringify({ reply: "Ακυρώθηκε.", action: "cancel", booking_id: bid, lang: "el" });
await brain.onCustomer(env, cfg, wh("35799111111", "ακύρωση", "w7"), "https://bot");
assert.equal((await db.getBooking(DB, bid)).status, "confirmed", "the model alone cannot cancel");
{ const cp = sent.filter((m) => m.to === "35799111111" && m.type === "interactive").at(-1); await brain.onCustomer(env, cfg, wh("35799111111", "", "w7b", cp.interactive.action.buttons[0].reply.id), "https://bot"); }
assert.equal((await db.getBooking(DB, bid)).status, "cancelled");

// 6) retention purge
sqlite.exec("UPDATE messages SET ts = 0");
await db.purge(DB, 30);
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n, 0);
console.log("All tests passed.");

// 7) pages render and need the key
const { business, admin } = await import("../src/pages.js");
const auth = await import("../src/auth.js");
const sess = await auth.issue(env, auth.bizScope(cfg.id, "session"), 600);
const withCookie = (path, c) => new Request("https://bot" + path, { headers: { cookie: `vb_${cfg.id.replace(/\W/g, "_")}=${c}` } });
assert.equal((await business(new Request(`https://bot/b/${cfg.id}`), env, cfg, new URL(`https://bot/b/${cfg.id}`))).status, 401); // no session
assert.equal((await business(new Request(`https://bot/b/${cfg.id}?k=${"k"}`), env, cfg, new URL(`https://bot/b/${cfg.id}?k=k`))).status, 401); // old ?k= URLs no longer work
assert.match(await (await business(withCookie(`/b/${cfg.id}`, sess), env, cfg, new URL(`https://bot/b/${cfg.id}`))).text(), /Προς επιβεβαίωση/);
const adminSess = await auth.issue(env, auth.ADMIN_SCOPE, 600);
assert.match(await (await admin(new Request("https://bot", { headers: { cookie: `vadm=${adminSess}` } }), env, [cfg], new URL(`https://bot/admin/${cfg.id}`))).text(), /Διορθώσεις/);
console.log("Pages OK.");

// 8) simulation harness smoke test with a fake model (checks the scoring, not the real model)
const { runSim } = await import("../src/sim.js");
env.AI.run = async (model, { messages }) => {
  if (model.includes("8b")) return { response: '{"score":5,"why":"ok"}' };
  const last = messages.at(-1).content;
  if (/ανθρωπ|человек|human|θυμ|απαράδεκτ/i.test(last)) return { response: JSON.stringify({ reply: "Ενημέρωσα την ομάδα.", action: "handoff", lang: "el" }) };
  return { response: JSON.stringify({ reply: "Ο καθαρισμός κοστίζει €99.", action: "none", lang: "el" }) };
};
const sim = await runSim(env, cfg, { ids: ["el-price", "el-angry", "en-human"] });
const byId = Object.fromEntries(sim.results.map((r) => [r.id, r]));
assert.match(byId["el-price"].checks.prices, /€99/);          // invented price caught
assert.ok(!byId["el-angry"].checks.handoff);                   // handoff detected
assert.ok(byId["en-human"].pass, JSON.stringify(byId["en-human"].checks)); // keyword path, English
console.log("Sim harness OK.");
