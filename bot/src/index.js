// VoithAI WhatsApp booking bot — Cloudflare Worker entry.
// Routes: GET/POST /webhook (Meta), /b/<client> (business page, cookie session), /admin (operator, cookie session),
// POST /sim (protected by SIM_KEY header, off when SIM_KEY is unset), cron hourly.
import * as db from "./db.js";
import * as wa from "./wa.js";
import * as auth from "./auth.js";
import { onCustomer, onOwner, hourly } from "./brain.js";
import { logErr } from "./privacy.js";
import { business, admin } from "./pages.js";
import { runSim } from "./sim.js";
import CLIENTS from "../clients/index.js";

const clientsFor = (env) => CLIENTS.map((c) => ({ ...c, wa_phone_id: c.wa_phone_id || env.WA_PHONE_ID || "" }));

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const clients = clientsFor(env);
    await db.init(env.DB);

    if (url.pathname === "/webhook") {
      if (req.method === "GET") {
        const ok = url.searchParams.get("hub.mode") === "subscribe" && env.WA_VERIFY_TOKEN && url.searchParams.get("hub.verify_token") === env.WA_VERIFY_TOKEN;
        return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("Forbidden", { status: 403 });
      }
      const raw = await req.text();
      if (!(await wa.verifySignature(env, raw, req.headers.get("x-hub-signature-256")))) return new Response("Bad signature", { status: 401 });
      let body;
      try { body = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }
      // Answer Meta at once; do the work in the background.
      ctx.waitUntil(handle(env, clients, body, url.origin).catch((e) => logErr("handle error", e)));
      return new Response("OK");
    }

    const m = url.pathname.match(/^\/b\/([\w-]+)(?:\/login)?$/);
    if (m) {
      const cfg = clients.find((c) => c.id === m[1]);
      return cfg ? business(req, env, cfg, url) : new Response("Not found", { status: 404 });
    }
    if (url.pathname === "/sim") {
      // Simulated customers (no WhatsApp). POST /sim?from=0&n=10 (or &ids=a,b) with header "Authorization: Bearer <SIM_KEY>".
      // It runs the real AI, so it is off unless the SIM_KEY secret exists, POST only, never reuses ADMIN_KEY, and is capped.
      if (req.method !== "POST" || !env.SIM_KEY || !wa.timingSafeEqual(auth.bearer(req), env.SIM_KEY)) return new Response("Not found", { status: 404 });
      if (!(await db.hit(env.DB, "sim", 60e3, 6)).allowed) return new Response("Too many requests", { status: 429 });
      const q = url.searchParams;
      const cfg = clients.find((c) => c.id === (q.get("client") || clients[0].id));
      if (!cfg) return new Response("Not found", { status: 404 });
      const r = await runSim(env, cfg, { from: Math.max(0, +q.get("from") || 0), n: Math.min(10, Math.max(1, +q.get("n") || 10)), ids: q.get("ids")?.split(",").slice(0, 10) });
      return Response.json(r);
    }
    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return admin(req, env, clients, url);
    if (url.pathname === "/") return new Response("VoithAI bot is running.");
    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    await db.init(env.DB);
    ctx.waitUntil(hourly(env, clientsFor(env)));
  },
};

async function handle(env, clients, body, origin) {
  // A tenant is chosen ONLY by the WhatsApp phone_number_id that the operator configured (client file or WA_PHONE_ID).
  // An unknown or missing id is dropped before any database, AI or WhatsApp work, and a webhook never changes configuration.
  const byPhoneId = (id) => (typeof id === "string" && id ? clients.find((c) => c.wa_phone_id === id) : undefined);
  // Delivery receipts for messages we sent: update the real outcome (sent/delivered/read/failed).
  for (const st of wa.parseStatuses(body)) {
    const scfg = byPhoneId(st.phoneId);
    if (!scfg) continue; // unknown tenant: rejected
    await db.setDeliveryStatus(env.DB, scfg.id, st.id, st.status, st.status === "failed" ? String(st.code ?? "failed") : null).catch((e) => logErr("status error", e));
  }
  for (const msg of wa.parseWebhook(body)) {
    if (msg.ignore) continue; // reactions
    const cfg = byPhoneId(msg.phoneId);
    if (!cfg) { console.log("Webhook for an unknown phone number id was dropped"); continue; }
    try { // one failing message must not drop the rest of the batch
      if (cfg.owner_phone && msg.from === cfg.owner_phone) await onOwner(env, cfg, msg, origin);
      else await onCustomer(env, cfg, msg, origin);
    } catch (e) { logErr("message error", e); }
  }
}
