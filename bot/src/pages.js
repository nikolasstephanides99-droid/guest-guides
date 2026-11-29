// Mobile HTML pages: business (see/confirm/cancel bookings) and admin (Nik: chats + corrections).
import * as db from "./db.js";
import * as wa from "./wa.js";
import { confirm, reject, cancel, bizKey } from "./brain.js";
import { human } from "./slots.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pick = (o, l = "el") => (typeof o === "string" ? o : o?.[l] || o?.el || "");

const page = (title, body) => new Response(`<!doctype html><html lang="el"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
:root{--bg:#f7f4ee;--card:#fff;--ink:#1d2b2a;--mut:#6b7775;--teal:#0f766e;--red:#b42318;--amber:#b45309;--line:#e6e0d6}
@media (prefers-color-scheme:dark){:root{--bg:#121816;--card:#1b2321;--ink:#e8efed;--mut:#9aa7a4;--line:#2b3532}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:640px;margin:0 auto;padding:16px}h1{font-size:20px;margin:4px 0 14px}h2{font-size:16px;margin:22px 0 8px;color:var(--mut)}
.c{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 14px;margin:0 0 10px}
.t{font-weight:600}.m{color:var(--mut);font-size:14px}.row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
button,.b{appearance:none;border:0;border-radius:10px;padding:11px 14px;font:600 15px system-ui;cursor:pointer;background:var(--teal);color:#fff;text-decoration:none;display:inline-block;min-height:44px}
.no{background:var(--red)}.gh{background:transparent;color:var(--ink);border:1px solid var(--line)}
.tag{display:inline-block;font-size:12px;font-weight:700;padding:2px 8px;border-radius:99px;background:var(--amber);color:#fff;margin-left:6px}
.ok{background:var(--teal)}form{margin:0}textarea,input{width:100%;font:15px system-ui;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
.msg{padding:8px 11px;border-radius:12px;margin:6px 0;max-width:85%;white-space:pre-wrap;word-wrap:break-word}.user{background:var(--card);border:1px solid var(--line)}
.bot{background:#d9f2ee;color:#123;margin-left:auto}.owner{background:#fde7c7;color:#321;margin-left:auto}.system{background:#fdd;color:#400;font-size:13px}
a{color:var(--teal)}
</style></head><body><main>${body}</main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

const paused = (c) => c?.paused && Date.now() - c.paused < 12 * 3600e3;
const back = (url) => Response.redirect(url, 303);
const deny = () => new Response("Not found", { status: 404 });

// ---------- business page ----------
export async function business(req, env, cfg, url) {
  if (!wa.timingSafeEqual(url.searchParams.get("k") || "", await bizKey(env, cfg.id))) return deny();
  const k = url.searchParams.get("k");
  if (req.method === "POST") {
    const f = await req.formData();
    const b = await db.getBooking(env.DB, f.get("id"));
    if (b && b.client === cfg.id) {
      const a = f.get("act");
      if (a === "ok") await confirm(env, cfg, b);
      else if (a === "no") await reject(env, cfg, b);
      else if (a === "cancel") await cancel(env, cfg, b, "business");
    }
    return back(`${url.origin}/b/${cfg.id}?k=${k}`);
  }
  const list = await db.upcoming(env.DB, cfg.id);
  const svc = (id) => pick(cfg.services.find((s) => s.id === id)?.name);
  const card = (b) => `<div class="c"><div class="t">${esc(human(b.start, cfg.timezone))}${b.status === "pending" ? '<span class="tag">Αναμονή</span>' : ""}</div>
<div>${esc(b.name || "—")} · <a href="tel:+${esc(b.phone)}">+${esc(b.phone)}</a></div><div class="m">${esc(svc(b.service))}${b.reason ? " · " + esc(b.reason) : ""}</div>
<form method="post" class="row"><input type="hidden" name="id" value="${esc(b.id)}">${b.status === "pending"
    ? '<button name="act" value="ok">✅ Επιβεβαίωση</button><button class="no" name="act" value="no">❌ Απόρριψη</button>'
    : '<button class="gh" name="act" value="cancel" onclick="return confirm(\'Ακύρωση ραντεβού;\')">Ακύρωση</button>'}</form></div>`;
  const pending = list.filter((b) => b.status === "pending"), conf = list.filter((b) => b.status === "confirmed");
  return page(`Ραντεβού – ${pick(cfg.name)}`, `<h1>${esc(pick(cfg.name))}</h1>
<h2>Προς επιβεβαίωση (${pending.length})</h2>${pending.map(card).join("") || '<p class="m">Κανένα.</p>'}
<h2>Επιβεβαιωμένα (${conf.length})</h2>${conf.map(card).join("") || '<p class="m">Κανένα.</p>'}
<p class="m">Η σελίδα δείχνει τις επόμενες 30 μέρες. Ανανέωση: τραβήξτε προς τα κάτω.</p>`);
}

// ---------- admin (Nik) ----------
export async function admin(req, env, clients, url) {
  const k = url.searchParams.get("k") || "";
  if (!env.ADMIN_KEY || !wa.timingSafeEqual(k, env.ADMIN_KEY)) return deny();
  const [, , cid, phone] = url.pathname.split("/"); // /admin/<client>/<phone>
  const cfg = clients.find((c) => c.id === cid);
  const base = (p = "") => `${url.origin}/admin${p}?k=${encodeURIComponent(k)}`;

  if (req.method === "POST" && cfg) {
    const f = await req.formData();
    const a = f.get("act"), ph = f.get("phone");
    if (a === "send" && ph && f.get("text")) {
      const text = String(f.get("text"));
      const r = await wa.sendText(env, cfg.wa_phone_id, ph, text);
      await db.logMessage(env.DB, cfg.id, ph, r.ok ? "owner" : "system", r.ok ? text : `NOT DELIVERED: ${text}`);
      await db.upsertContact(env.DB, cfg.id, ph, { paused: Date.now() });
    } else if (a === "pause" && ph) await db.upsertContact(env.DB, cfg.id, ph, { paused: Date.now() });
    else if (a === "resume" && ph) await db.upsertContact(env.DB, cfg.id, ph, { paused: 0 });
    else if (a === "fix" && f.get("q") && f.get("a")) await db.addCorrection(env.DB, cfg.id, String(f.get("q")), String(f.get("a")));
    else if (a === "delfix") await db.deleteCorrection(env.DB, Number(f.get("id")));
    return back(base(`/${cfg.id}${ph && a !== "fix" && a !== "delfix" ? "/" + ph : ""}`));
  }

  if (!cfg) {
    const rows = await Promise.all(clients.map(async (c) => `<div class="c"><div class="t">${esc(pick(c.name))}</div><div class="m">${esc(c.id)} · ${c.confirm_mode === "owner" ? "επιβεβαίωση από επιχείρηση" : "αυτόματη κράτηση"}</div>
<div class="row"><a class="b" href="${base("/" + c.id)}">Συνομιλίες</a><a class="b gh" href="${url.origin}/b/${c.id}?k=${await bizKey(env, c.id)}">Σελίδα επιχείρησης</a></div></div>`));
    return page("VoithAI admin", `<h1>VoithAI · Πελάτες</h1>${rows.join("")}`);
  }

  if (!phone) {
    const convs = await db.conversations(env.DB, cfg.id);
    const fixes = await db.corrections(env.DB, cfg.id);
    return page(`Admin – ${cfg.id}`, `<p><a href="${base()}">← Πελάτες</a></p><h1>${esc(pick(cfg.name))}</h1>
<h2>Συνομιλίες (${convs.length})</h2>${convs.map((c) => `<a href="${base(`/${cfg.id}/${c.phone}`)}" style="text-decoration:none;color:inherit"><div class="c"><div class="t">${esc(c.name || "+" + c.phone)}${paused(c) ? '<span class="tag">Άνθρωπος</span>' : ""}</div><div class="m">+${esc(c.phone)} · ${c.n} μηνύματα · ${esc(human(c.ts, cfg.timezone))}</div></div></a>`).join("") || '<p class="m">Καμία ακόμα.</p>'}
<h2>Διορθώσεις απαντήσεων (${fixes.length})</h2>${fixes.map((x) => `<div class="c"><div class="t">${esc(x.question)}</div><div>${esc(x.answer)}</div><form method="post" class="row"><input type="hidden" name="id" value="${x.id}"><button class="gh" name="act" value="delfix">Διαγραφή</button></form></div>`).join("")}
<div class="c"><form method="post"><div class="t">Νέα διόρθωση</div><p class="m">Ερώτηση πελάτη και η σωστή απάντηση. Το bot την ακολουθεί από το επόμενο μήνυμα.</p>
<input name="q" placeholder="π.χ. Δέχεστε κάρτα;" required><p></p><textarea name="a" rows="3" placeholder="π.χ. Ναι, δεχόμαστε όλες τις κάρτες." required></textarea><div class="row"><button name="act" value="fix">Αποθήκευση</button></div></form></div>`);
  }

  const msgs = await db.history(env.DB, cfg.id, phone, 200);
  const c = await db.getContact(env.DB, cfg.id, phone);
  const lastQ = [...msgs].reverse().find((m) => m.role === "user")?.text || "";
  return page(`+${phone}`, `<p><a href="${base("/" + cfg.id)}">← Συνομιλίες</a></p><h1>${esc(c?.name || "+" + phone)} <span class="m">+${esc(phone)}</span></h1>
${msgs.map((m) => `<div class="msg ${m.role}">${esc(m.text)}<div class="m">${esc(human(m.ts, cfg.timezone))}</div></div>`).join("")}
<div class="c"><form method="post"><input type="hidden" name="phone" value="${esc(phone)}"><div class="t">Απάντηση ως άνθρωπος</div><p class="m">Το bot σταματά για 12 ώρες σε αυτόν τον πελάτη.</p><textarea name="text" rows="3" required></textarea><div class="row"><button name="act" value="send">Αποστολή</button></div></form>
<form method="post" class="row"><input type="hidden" name="phone" value="${esc(phone)}">${paused(c) ? '<button class="gh" name="act" value="resume">▶ Επανεκκίνηση bot</button>' : '<button class="gh" name="act" value="pause">⏸ Παύση bot</button>'}</form></div>
<div class="c"><form method="post"><div class="t">Διόρθωση λάθος απάντησης</div><input name="q" value="${esc(lastQ.slice(0, 300))}" required><p></p><textarea name="a" rows="3" placeholder="Η σωστή απάντηση" required></textarea><div class="row"><button name="act" value="fix">Αποθήκευση διόρθωσης</button></div></form></div>`);
}
