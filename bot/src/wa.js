// WhatsApp Cloud API (Meta). Messages inside the 24h customer window are free.
import { logErr, safeCode } from "./privacy.js";
const API = "https://graph.facebook.com/v21.0";

// ok = Meta ACCEPTED the message (it may still fail later: see parseStatuses). id = WhatsApp message id.
// Meta error 131047 = "more than 24 hours since the customer last wrote": a free-form message cannot be sent.
async function send(env, phoneId, payload) {
  if (env.SIM) { env.SIM.push(payload); return { ok: true, id: `sim-${env.SIM.length}` }; } // simulation: never reaches WhatsApp
  let r, body = {};
  try {
    r = await fetch(`${API}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.WA_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
    });
    body = await r.json().catch(() => ({}));
  } catch (e) {
    logErr("WA send network error", e);
    return { ok: false, id: null, status: 0, code: "network", error: { message: "network error" } };
  }
  if (!r.ok) console.log("WA send failed", r.status, safeCode(body.error?.code) ?? ""); // never the whole body: it can echo the number / text
  const code = safeCode(body.error?.code); // never a raw provider field
  return { ok: r.ok, id: body.messages?.[0]?.id || null, status: r.status, code, windowClosed: code === 131047 };
}

export const sendText = (env, phoneId, to, text) =>
  send(env, phoneId, { to, type: "text", text: { body: text.slice(0, 4000) } });

// Up to 3 reply buttons: [{id, title<=20}]
export const sendButtons = (env, phoneId, to, text, buttons) =>
  send(env, phoneId, {
    to, type: "interactive",
    interactive: {
      type: "button", body: { text: text.slice(0, 1000) },
      action: { buttons: buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  });

// Business-initiated message outside 24h window (paid, needs approved template).
export const sendTemplate = (env, phoneId, to, name, lang, params) =>
  send(env, phoneId, {
    to, type: "template",
    template: { name, language: { code: lang }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] },
  });

// Verify X-Hub-Signature-256 with the Meta app secret.
export async function verifySignature(env, raw, header) {
  if (!env.WA_APP_SECRET) return false; // fail closed: without the secret nobody can prove a request came from Meta
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.WA_APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(hex, header.slice(7));
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// Flatten a webhook payload into simple incoming messages.
export function parseWebhook(body) {
  const out = [];
  for (const e of Array.isArray(body?.entry) ? body.entry : []) {
    for (const c of Array.isArray(e?.changes) ? e.changes : []) {
      const v = c && typeof c.value === "object" && c.value ? c.value : {};
      const phoneId = typeof v.metadata?.phone_number_id === "string" ? v.metadata.phone_number_id : null;
      const names = Object.fromEntries((Array.isArray(v.contacts) ? v.contacts : []).filter((x) => x && typeof x === "object" && typeof x.wa_id === "string").map((x) => [x.wa_id, typeof x.profile?.name === "string" ? x.profile.name : undefined]));
      for (const m of Array.isArray(v.messages) ? v.messages : []) {
        if (!m || typeof m !== "object" || typeof m.from !== "string" || typeof m.id !== "string") continue; // malformed entry: skipped, siblings still processed
        try {
          let text = "", button = null, buttonKind = null, unsupported = null, ignore = false;
          if (m.type === "text") text = typeof m.text?.body === "string" ? m.text.body : "";
          else if (m.type === "interactive") {
            // buttonKind says WHAT was pressed: only a genuine reply button ("button_reply") may confirm a booking proposal.
            const i = m.interactive || {};
            const genuine = i.button_reply && !i.list_reply && (i.type === undefined || i.type === "button_reply");
            const r = genuine ? i.button_reply : i.list_reply || i.button_reply;
            button = r?.id; text = r?.title || ""; buttonKind = genuine ? "button_reply" : r ? "list_reply" : null;
          } else if (m.type === "button") { button = m.button?.payload; text = m.button?.text || ""; buttonKind = "template_button"; }
          else if (m.type === "reaction") ignore = true; // an emoji reaction needs no reply
          else unsupported = String(m.type || "unknown"); // audio, voice, image, video, document, sticker, location, contacts, unsupported...
          if (!ignore && !unsupported && !String(text).trim() && !button) unsupported = "empty";
          out.push({ phoneId, from: m.from, waId: m.id, text, button, buttonKind, unsupported, ignore, profileName: names[m.from] });
        } catch { /* one malformed message never blocks its siblings */ }
      }
    }
  }
  return out;
}

// Delivery receipts: [{id, status: sent|delivered|read|failed, code}] for messages we sent earlier.
export function parseStatuses(body) {
  const out = [];
  const arr = (x) => (Array.isArray(x) ? x : []);
  for (const e of arr(body?.entry))
    for (const c of arr(e?.changes))
      for (const st of arr(c?.value?.statuses)) {
        if (!st || typeof st !== "object" || typeof st.id !== "string" || typeof st.status !== "string") continue; // malformed item: skipped, siblings still processed
        out.push({ id: st.id, status: st.status, phoneId: typeof c.value?.metadata?.phone_number_id === "string" ? c.value.metadata.phone_number_id : null, code: safeCode(Array.isArray(st.errors) ? st.errors[0]?.code : null) });
      }
  return out;
}
