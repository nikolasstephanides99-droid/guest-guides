// Conversation logic: prompt, AI reply, booking actions, owner confirmations.
import * as db from "./db.js";
import * as wa from "./wa.js";
import * as gcal from "./gcal.js";
import { complete } from "./ai.js";
import { freeSlots, slotsForPrompt, localToTs, tsToLocal, human } from "./slots.js";

const T = {
  pending: { el: "Το αίτημά σας στάλθηκε. Θα σας επιβεβαιώσουμε σύντομα εδώ.", en: "Your request was sent. We will confirm here shortly.", ru: "Ваш запрос отправлен. Мы скоро подтвердим его здесь." },
  confirmed: { el: "✅ Το ραντεβού σας επιβεβαιώθηκε:", en: "✅ Your appointment is confirmed:", ru: "✅ Ваша запись подтверждена:" },
  rejected: { el: "Δυστυχώς αυτή η ώρα δεν είναι διαθέσιμη. Θέλετε να επιλέξουμε άλλη;", en: "Sorry, that time is not available. Shall we pick another?", ru: "К сожалению, это время недоступно. Подобрать другое?" },
  cancelled: { el: "Το ραντεβού σας ακυρώθηκε:", en: "Your appointment was cancelled:", ru: "Ваша запись отменена:" },
  taken: { el: "Αυτή η ώρα δεν είναι πλέον ελεύθερη. Ελεύθερες ώρες:", en: "That time is no longer free. Free times:", ru: "Это время уже занято. Свободное время:" },
  error: { el: "Συγγνώμη, υπάρχει τεχνικό πρόβλημα. Θα σας απαντήσει σύντομα κάποιος από την επιχείρηση.", en: "Sorry, there is a technical problem. Someone from the business will reply shortly.", ru: "Извините, техническая проблема. Сотрудник скоро вам ответит." },
};

export const detectLang = (s) => (/[Ͱ-Ͽἀ-῿]/.test(s) ? "el" : /[Ѐ-ӿ]/.test(s) ? "ru" : "en");
const pick = (obj, lang) => (typeof obj === "string" ? obj : obj?.[lang] || obj?.el || obj?.en || "");
const PAUSE_MS = 12 * 3600e3; // bot stays quiet this long after a human takes over

// ---------- incoming customer message ----------
export async function onCustomer(env, cfg, msg, origin) {
  const { DB } = env;
  const phone = msg.from;
  const fresh = await db.logMessage(DB, cfg.id, phone, "user", msg.text, msg.waId);
  if (!fresh) return; // duplicate webhook
  const before = await db.getContact(DB, cfg.id, phone);
  const lang = detectLang(msg.text) === "en" && before?.lang ? before.lang : detectLang(msg.text);
  const contact = await db.upsertContact(DB, cfg.id, phone, { lang, last_in: Date.now(), name: before?.name || undefined });
  if (contact.paused && Date.now() - contact.paused < PAUSE_MS) return; // a human is handling it

  const say = async (text) => {
    await wa.sendText(env, cfg.wa_phone_id || msg.phoneId, phone, text);
    await db.logMessage(DB, cfg.id, phone, "bot", text);
  };

  let out;
  let slots = [];
  try {
    slots = await availability(env, cfg);
    const system = await buildPrompt(env, cfg, phone, contact, slots);
    const hist = toChat(await db.history(DB, cfg.id, phone, 14));
    out = await complete(env, system, hist);
  } catch (e) {
    console.log("AI/availability error", e.stack || e);
    await say(pick(T.error, lang));
    await handoff(env, cfg, phone, msg.text, origin);
    return;
  }

  const L = ["el", "en", "ru"].includes(out.lang) ? out.lang : lang;
  if (L !== contact.lang) await db.upsertContact(DB, cfg.id, phone, { lang: L });
  let reply = String(out.reply || "").trim();
  if (!before) reply = `${pick(cfg.ai_disclosure, L)}\n\n${reply}`.trim(); // first contact: always disclose AI

  if (out.action === "book") {
    const r = await requestBooking(env, cfg, phone, out, L, contact, origin);
    if (!r.ok) reply = `${pick(T.taken, L)}\n${slotsForPrompt(r.slots || slots, cfg.timezone, 3, 6)}`;
    else if (r.pending) reply = `${reply ? reply + "\n\n" : ""}${pick(T.pending, L)}`;
  } else if (out.action === "cancel" && out.booking_id) {
    const b = await db.getBooking(DB, out.booking_id);
    if (b && b.phone === phone && b.client === cfg.id) await cancel(env, cfg, b, "customer");
  } else if (out.action === "handoff") {
    if (!reply) reply = pick(cfg.handoff_text, L);
    await handoff(env, cfg, phone, msg.text, origin);
  }
  if (reply) await say(reply);
}

function toChat(rows) {
  const out = [];
  for (const r of rows) {
    const role = r.role === "user" ? "user" : "assistant";
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += "\n" + r.text;
    else out.push({ role, content: r.text });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

// Free slots for the next booking_days (calendar + our own pending/confirmed bookings).
export async function availability(env, cfg, minutes) {
  const from = Date.now(), to = from + ((cfg.booking_days || 14) + 1) * 864e5;
  const busy = (await db.activeBookings(env.DB, cfg.id, from, to)).map((b) => ({ start: b.start, end: b.end }));
  if (gcal.enabled(env, cfg)) busy.push(...(await gcal.busy(env, cfg, from, to)));
  return freeSlots(cfg, busy, from, minutes || cfg.slot_minutes);
}

async function buildPrompt(env, cfg, phone, contact, slots) {
  const tz = cfg.timezone;
  const fixes = await db.corrections(env.DB, cfg.id);
  const mine = await db.phoneBookings(env.DB, cfg.id, phone);
  const svc = cfg.services.map((s) => `- ${s.id} | ${pick(s.name, "en")} / ${pick(s.name, "el")} | ${s.minutes} min | ${s.price || "ask"}`).join("\n");
  return `You are the WhatsApp booking assistant of "${pick(cfg.name, "el")}" / "${pick(cfg.name, "en")}" (${cfg.profession}), ${cfg.address}.
You are an AI assistant, not a human. If asked, say so clearly.
Reply in the customer's language: Greek (formal, use "σας"), English or Russian (use "Вы"). Be warm and short: max 3 short sentences. No markdown.
Now: ${tsToLocal(Date.now(), tz)} (${tz}).

BUSINESS INFO:
${cfg.info}
Opening hours: ${cfg.hours_text}

SERVICES (id | name | duration | price):
${svc}

FAQ:
${(cfg.faq || []).map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n")}
${fixes.length ? `\nCORRECTIONS FROM THE OWNER (always follow, they override everything above):\n${fixes.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n")}\n` : ""}
NEVER: ${(cfg.forbidden || []).join("; ")}.
Never give medical, legal or financial advice or a diagnosis. Never ask for health details. For the booking reason accept only a few neutral words (e.g. "check-up", "pain", "cleaning").
If you are not sure about an answer, the customer asks for a human, complains, or it is an emergency: use action "handoff" and say a colleague will reply soon.

FREE SLOTS (local time; offer ONLY these, never invent times):
${slotsForPrompt(slots, tz)}

CUSTOMER: name ${contact.name ? `"${contact.name}"` : "unknown"}.
${mine.length ? `Existing bookings:\n${mine.map((b) => `- booking_id ${b.id}: ${tsToLocal(b.start, tz)} ${b.service} (${b.status})`).join("\n")}` : "No upcoming bookings."}

BOOKING: find the service, ask the preferred day/time, offer 1-3 free slots, ask the full name if unknown. Only when the customer clearly chose ONE slot and you know the name, use action "book". ${cfg.confirm_mode === "owner" ? "Bookings are confirmed by the staff, so say the request is being sent for confirmation." : "Say the appointment is booked."}
To cancel an existing booking use action "cancel" with its booking_id. To move a booking: cancel it and book the new slot (two steps).

OUTPUT: only one JSON object, nothing else:
{"reply":"message to the customer","action":"none|book|cancel|handoff","slot":"YYYY-MM-DDTHH:MM","service":"service id","name":"customer full name","reason":"max 5 words","booking_id":"","lang":"el|en|ru"}`;
}

// ---------- booking actions ----------
async function requestBooking(env, cfg, phone, out, lang, contact, origin) {
  const service = cfg.services.find((s) => s.id === out.service) || cfg.services[0];
  const start = localToTs(out.slot, cfg.timezone);
  const slots = await availability(env, cfg, service.minutes);
  if (!start || !slots.includes(start)) return { ok: false, slots };
  const name = String(out.name || contact.name || "").slice(0, 60);
  if (name) await db.upsertContact(env.DB, cfg.id, phone, { name });
  const b = {
    id: crypto.randomUUID().slice(0, 8), client: cfg.id, phone, name, service: service.id,
    reason: String(out.reason || "").slice(0, 60), start, end: start + service.minutes * 60e3,
    status: cfg.confirm_mode === "owner" ? "pending" : "confirmed",
  };
  if (b.status === "confirmed" && gcal.enabled(env, cfg)) b.gcal_id = await gcal.createEvent(env, cfg, b, eventTitle(cfg, b));
  await db.addBooking(env.DB, b);
  const when = human(b.start, cfg.timezone, "el");
  if (b.status === "pending") {
    await notifyOwner(env, cfg, `🗓 Νέο αίτημα ραντεβού\n${name} (+${phone})\n${pick(service.name, "el")}\n${when}${b.reason ? `\nΛόγος: ${b.reason}` : ""}`,
      [{ id: `ok:${b.id}`, title: "✅ Επιβεβαίωση" }, { id: `no:${b.id}`, title: "❌ Απόρριψη" }], origin);
  } else {
    await notifyOwner(env, cfg, `✅ Νέο ραντεβού: ${name} (+${phone}), ${pick(service.name, "el")}, ${when}`, null, origin);
  }
  return { ok: true, pending: b.status === "pending", booking: b };
}

const eventTitle = (cfg, b) => `${b.name || "+" + b.phone} – ${pick(cfg.services.find((s) => s.id === b.service)?.name, "el")}`;

export async function confirm(env, cfg, b) {
  if (b.status !== "pending") return false;
  let gcalId = null;
  if (gcal.enabled(env, cfg)) gcalId = await gcal.createEvent(env, cfg, b, eventTitle(cfg, b));
  await db.setBooking(env.DB, b.id, { status: "confirmed", gcal_id: gcalId });
  await tellCustomer(env, cfg, b, "confirmed");
  return true;
}

export async function reject(env, cfg, b) {
  if (b.status !== "pending") return false;
  await db.setBooking(env.DB, b.id, { status: "rejected" });
  await tellCustomer(env, cfg, b, "rejected");
  return true;
}

export async function cancel(env, cfg, b, by) {
  if (!["pending", "confirmed"].includes(b.status)) return false;
  if (b.gcal_id && gcal.enabled(env, cfg)) await gcal.deleteEvent(env, cfg, b.gcal_id).catch((e) => console.log(e.message));
  await db.setBooking(env.DB, b.id, { status: "cancelled" });
  if (by === "customer") await notifyOwner(env, cfg, `❌ Ακύρωση από πελάτη: ${b.name} (+${b.phone}), ${human(b.start, cfg.timezone, "el")}`);
  else await tellCustomer(env, cfg, b, "cancelled");
  return true;
}

async function tellCustomer(env, cfg, b, kind) {
  const c = await db.getContact(env.DB, cfg.id, b.phone);
  const lang = c?.lang || "el";
  const svc = pick(cfg.services.find((s) => s.id === b.service)?.name, lang);
  const text = kind === "rejected" ? pick(T.rejected, lang) : `${pick(T[kind], lang)}\n${svc}, ${human(b.start, cfg.timezone, lang)}\n${pick(cfg.name, lang)}, ${cfg.address}`;
  // Free only inside 24h of the customer's last message; otherwise Meta rejects it (needs a paid template).
  const r = await wa.sendText(env, cfg.wa_phone_id, b.phone, text);
  await db.logMessage(env.DB, cfg.id, b.phone, r.ok ? "bot" : "system", r.ok ? text : `NOT DELIVERED (24h window closed): ${text}`);
}

async function notifyOwner(env, cfg, text, buttons, origin) {
  if (!cfg.owner_phone) return;
  const link = origin ? `\n${origin}/b/${cfg.id}?k=${await bizKey(env, cfg.id)}` : "";
  const r = buttons ? await wa.sendButtons(env, cfg.wa_phone_id, cfg.owner_phone, text + link, buttons) : await wa.sendText(env, cfg.wa_phone_id, cfg.owner_phone, text + link);
  if (!r.ok) console.log("Owner not reachable on WhatsApp (24h window). They must use the business page.");
}

async function handoff(env, cfg, phone, lastText, origin) {
  await db.upsertContact(env.DB, cfg.id, phone, { paused: Date.now() });
  await notifyOwner(env, cfg, `🙋 Ο πελάτης +${phone} θέλει άνθρωπο.\n«${lastText.slice(0, 200)}»\nΑπαντήστε του: https://wa.me/${phone}`, null, origin);
}

// ---------- messages from the business owner ----------
export async function onOwner(env, cfg, msg, origin) {
  const [act, id] = String(msg.button || "").split(":");
  if (act === "ok" || act === "no") {
    const b = await db.getBooking(env.DB, id);
    const done = b && b.client === cfg.id && (act === "ok" ? await confirm(env, cfg, b) : await reject(env, cfg, b));
    await wa.sendText(env, cfg.wa_phone_id, msg.from, done ? (act === "ok" ? "✅ Επιβεβαιώθηκε, ο πελάτης ενημερώθηκε." : "Απορρίφθηκε, ο πελάτης ενημερώθηκε.") : "Το ραντεβού έχει ήδη διεκπεραιωθεί.");
    return;
  }
  // "link"/"σελίδα": send the business page link (also reopens the free 24h window).
  if (/^\s*(link|λινκ|σελίδα|σελιδα|ραντεβού|ραντεβου)\s*$/i.test(msg.text)) {
    await wa.sendText(env, cfg.wa_phone_id, msg.from, `Τα ραντεβού σας: ${origin}/b/${cfg.id}?k=${await bizKey(env, cfg.id)}`);
    return;
  }
  return onCustomer(env, cfg, msg, origin); // anything else: the owner can test the bot like a customer
}

// Per-business page key, derived from ADMIN_KEY (no extra secret to manage).
export async function bizKey(env, clientId) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ADMIN_KEY || "dev"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("biz:" + clientId)));
  return [...sig.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- hourly job ----------
export async function hourly(env, clients) {
  await db.purge(env.DB, Number(env.RETENTION_DAYS || 30));
  if (env.REMINDERS_ENABLED !== "true") return;
  const from = Date.now() + 20 * 3600e3, to = Date.now() + 28 * 3600e3;
  for (const b of await db.dueReminders(env.DB, from, to)) {
    const cfg = clients.find((c) => c.id === b.client);
    if (!cfg?.reminder_template) continue;
    const c = await db.getContact(env.DB, cfg.id, b.phone);
    const lang = c?.lang || "el";
    const r = await wa.sendTemplate(env, cfg.wa_phone_id, b.phone, cfg.reminder_template, lang, [b.name || "", human(b.start, cfg.timezone, lang)]);
    if (r.ok) await db.setBooking(env.DB, b.id, { reminded: 1 });
  }
}
