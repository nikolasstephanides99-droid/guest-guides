// Mobile HTML pages: business (see/confirm/cancel bookings) and admin (Nik: chats + corrections).
import * as db from "./db.js";
import * as wa from "./wa.js";
import { confirm, reject, cancel } from "./brain.js";
import * as auth from "./auth.js";
import { human } from "./slots.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pick = (o, l = "el") => (typeof o === "string" ? o : o?.[l] || o?.el || "");

const page = (title, body, status = 200, extra = {}) => new Response(`<!doctype html><html lang="el"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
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
</style></head><body><main>${body}</main></body></html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY", ...extra } });

const paused = (c) => c?.paused && Date.now() - c.paused < 12 * 3600e3;
const back = (url, cookies = []) => {
  const h = new Headers({ location: url, "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { status: 303, headers: h });
};
const deny = () => new Response("Not found", { status: 404 });
const LOGIN_LIMIT = [10 * 60e3, 10]; // failed/attempted logins per IP per 10 minutes
const tooMany = () => page("Πολλές προσπάθειες", `<h1>Πολλές προσπάθειες</h1><p class="m">Δοκιμάστε ξανά σε 10 λεπτά.</p>`, 429);
const forbidden = () => new Response("Forbidden", { status: 403 });

// ---------- business page ----------
// Access = a signed cookie session bound to THIS business only (scope "biz-session:<id>").
// The owner gets a 15-minute login link on WhatsApp (word "σελίδα"); opening it sets the cookie and redirects to a clean URL.
export async function business(req, env, cfg, url) {
  const base = auth.bizUrl(url.origin, cfg.id);
  const cookieName = "vb_" + cfg.id.replace(/\W/g, "_");
  const cpath = `/b/${cfg.id}`;

  if (url.pathname === `${cpath}/login`) {
    const rl = await db.hit(env.DB, `login:${auth.clientIp(req)}`, ...LOGIN_LIMIT);
    if (!rl.allowed) return tooMany();
    if (!(await auth.verify(env, auth.bizScope(cfg.id, "link"), url.searchParams.get("t")))) {
      return page("Το link έληξε", `<h1>Το link δεν ισχύει</h1><p class="m">Έληξε ή δεν είναι σωστό. Γράψτε «σελίδα» στο WhatsApp του bot για νέο link.</p>`, 401);
    }
    const session = await auth.issue(env, auth.bizScope(cfg.id, "session"), auth.SESSION_TTL);
    return back(base, [auth.setCookie(cookieName, session, cpath, auth.SESSION_TTL)]);
  }
  if (url.pathname !== cpath) return deny();

  if (!(await auth.verify(env, auth.bizScope(cfg.id, "session"), auth.readCookie(req, cookieName)))) {
    return page("Σύνδεση", `<h1>${esc(pick(cfg.name))}</h1><p class="m">Για να δείτε τα ραντεβού, γράψτε «σελίδα» στο WhatsApp του bot και ανοίξτε το link που θα λάβετε.</p>`, 401);
  }
  if (req.method === "POST") {
    if (!auth.sameOrigin(req, url)) return forbidden();
    const f = await req.formData();
    const a = f.get("act");
    if (a === "logout") return back(base, [auth.setCookie(cookieName, "", cpath, 0)]);
    const b = await db.getBooking(env.DB, String(f.get("id") || ""));
    if (b && b.client === cfg.id) { // a booking of another business is ignored
      if (a === "ok") await confirm(env, cfg, b);
      else if (a === "no") await reject(env, cfg, b);
      else if (a === "cancel") await cancel(env, cfg, b, "business");
    }
    return back(base);
  }
  const list = await db.upcoming(env.DB, cfg.id);
  const svc = (id) => pick(cfg.services.find((s) => s.id === id)?.name, "el");
  const failed = await db.failedDeliveries(env.DB, cfg.id, "%");
  const changes = await db.activeReplacementOriginalStarts(env.DB, cfg.id); // pending reschedule requests: new id -> original start
  const ownerMissed = new Set(failed.filter((d) => d.kind === "owner_notify").map((d) => d.ref));
  const card = (b) => `<div class="c"><div class="t">${esc(human(b.start, cfg.timezone))}${b.status === "pending" ? `<span class="tag">${changes.has(b.id) ? "Αίτημα αλλαγής" : "Αναμονή"}</span>` : ""}${ownerMissed.has(b.id) ? '<span class="tag no">Χωρίς ειδοποίηση</span>' : ""}</div>
<div>${esc(b.name || "—")} · <a href="tel:+${esc(b.phone)}">+${esc(b.phone)}</a></div><div class="m">${esc(svc(b.service))}</div>${changes.has(b.id) ? `<div class="m">Μετακίνηση από: ${esc(human(changes.get(b.id), cfg.timezone))}</div>` : ""}
<form method="post" class="row"><input type="hidden" name="id" value="${esc(b.id)}">${b.status === "pending"
    ? '<button name="act" value="ok">✅ Επιβεβαίωση</button><button class="no" name="act" value="no">❌ Απόρριψη</button>'
    : '<button class="gh" name="act" value="cancel" onclick="return confirm(\'Ακύρωση ραντεβού;\')">Ακύρωση</button>'}</form></div>`;
  const pending = list.filter((b) => b.status === "pending"), conf = list.filter((b) => b.status === "confirmed");
  // Customers whose confirmation/rejection/cancellation WhatsApp could not be sent: the business must tell them.
  const unnotified = failed.filter((d) => d.kind.startsWith("booking_"));
  const warn = unnotified.length ? `<h2>⚠️ Πελάτες που ΔΕΝ ενημερώθηκαν (${unnotified.length})</h2>${unnotified.map((d) => `<div class="c"><div class="t">${esc(d.name || "+" + d.phone)} · ${esc(d.kind.replace("booking_", ""))}</div><div class="m">${d.bstatus ? esc(human(d.start, cfg.timezone)) + " · " : ""}Το WhatsApp δεν στάλθηκε${d.error === "window_closed_24h" ? " (πέρασαν 24 ώρες από το τελευταίο μήνυμα του πελάτη)" : ""}.</div><div class="row"><a class="b" href="https://wa.me/${esc(d.phone)}">Στείλτε του εσείς</a></div></div>`).join("")}` : "";
  return page(`Ραντεβού – ${pick(cfg.name)}`, `<h1>${esc(pick(cfg.name))}</h1>${warn}
<h2>Προς επιβεβαίωση (${pending.length})</h2>${pending.map(card).join("") || '<p class="m">Κανένα.</p>'}
<h2>Επιβεβαιωμένα (${conf.length})</h2>${conf.map(card).join("") || '<p class="m">Κανένα.</p>'}
<p class="m">Η σελίδα δείχνει τις επόμενες 30 μέρες. Ανανέωση: τραβήξτε προς τα κάτω.</p>
<form method="post"><button class="gh" name="act" value="logout">Αποσύνδεση</button></form>`);
}

// ---------- admin (operator) ----------
// The operator key is typed into a login form (POST body, never in a URL) and swapped for an 8-hour cookie session.
// The admin sees every business by design; business owners have their own isolated sessions (see business()).
export async function admin(req, env, clients, url) {
  const base = (p = "") => `${url.origin}/admin${p}`;
  if (url.pathname === "/admin/login") {
    if (req.method === "POST") {
      const rl = await db.hit(env.DB, `login:${auth.clientIp(req)}`, ...LOGIN_LIMIT);
      if (!rl.allowed) return tooMany();
      if (!auth.sameOrigin(req, url)) return forbidden();
      const f = await req.formData();
      const key = String(f.get("key") || "");
      if (env.ADMIN_KEY && wa.timingSafeEqual(key, env.ADMIN_KEY)) {
        const session = await auth.issue(env, auth.ADMIN_SCOPE, auth.SESSION_TTL);
        if (session) return back(base(), [auth.setCookie("vadm", session, "/admin", auth.SESSION_TTL)]);
      }
      return loginForm("Λάθος κωδικός.", 401);
    }
    return loginForm();
  }
  if (!(await auth.verify(env, auth.ADMIN_SCOPE, auth.readCookie(req, "vadm")))) return back(base("/login"));

  const [, , cid, phone] = url.pathname.split("/"); // /admin/<client>/<phone>
  const cfg = clients.find((c) => c.id === cid);

  if (req.method === "POST") {
    if (!auth.sameOrigin(req, url)) return forbidden();
    const f = await req.formData();
    if (f.get("act") === "logout") return back(base("/login"), [auth.setCookie("vadm", "", "/admin", 0)]);
    if (cfg) {
      const a = f.get("act"), ph = f.get("phone");
      if (a === "send" && ph && f.get("text")) {
        const text = String(f.get("text"));
        const r = await wa.sendText(env, cfg.wa_phone_id, ph, text);
        await db.logDelivery(env.DB, { client: cfg.id, phone: ph, kind: "human", wa_id: r.id, status: r.ok ? "accepted" : "failed", error: r.ok ? null : r.windowClosed ? "window_closed_24h" : String(r.code ?? r.status ?? "error") });
        await db.logMessage(env.DB, cfg.id, ph, r.ok ? "owner" : "system", r.ok ? text : `NOT DELIVERED${r.windowClosed ? " (24h window closed)" : ""}: ${text}`, r.ok ? r.id : null);
        await db.upsertContact(env.DB, cfg.id, ph, { paused: Date.now() });
      } else if (a === "pause" && ph) await db.upsertContact(env.DB, cfg.id, ph, { paused: Date.now() });
      else if (a === "resume" && ph) await db.upsertContact(env.DB, cfg.id, ph, { paused: 0 });
      else if (a === "fix" && f.get("q") && f.get("a")) { if (!(await db.addCorrection(env.DB, cfg.id, String(f.get("q")), String(f.get("a"))))) return back(base(`/${cfg.id}?fix=rejected`)); }
      else if (a === "delfix") await db.deleteCorrection(env.DB, cfg.id, Number(f.get("id")));
      return back(base(`/${cfg.id}${ph && a !== "fix" && a !== "delfix" ? "/" + ph : ""}`));
    }
  }

  if (!cfg) {
    const rows = await Promise.all(clients.map(async (c) => `<div class="c"><div class="t">${esc(pick(c.name))}</div><div class="m">${esc(c.id)} · ${c.confirm_mode === "owner" ? "επιβεβαίωση από επιχείρηση" : "αυτόματη κράτηση"}</div>
<div class="row"><a class="b" href="${base("/" + c.id)}">Συνομιλίες</a>${(await auth.bizLoginUrl(env, url.origin, c.id)) ? `<a class="b gh" href="${esc(await auth.bizLoginUrl(env, url.origin, c.id))}">Σελίδα επιχείρησης</a>` : ""}</div></div>`));
    return page("VoithAI admin", `<h1>VoithAI · Πελάτες</h1>${rows.join("")}<form method="post"><button class="gh" name="act" value="logout">Αποσύνδεση</button></form>`);
  }

  if (!phone) {
    const convs = await db.conversations(env.DB, cfg.id);
    const fixes = await db.corrections(env.DB, cfg.id);
    return page(`Admin – ${cfg.id}`, `<p><a href="${base()}">← Πελάτες</a></p><h1>${esc(pick(cfg.name))}</h1>
<h2>Συνομιλίες (${convs.length})</h2>${convs.map((c) => `<a href="${base(`/${cfg.id}/${encodeURIComponent(c.phone)}`)}" style="text-decoration:none;color:inherit"><div class="c"><div class="t">${esc(c.name || "+" + c.phone)}${paused(c) ? '<span class="tag">Άνθρωπος</span>' : ""}</div><div class="m">+${esc(c.phone)} · ${c.n} μηνύματα · ${esc(human(c.ts, cfg.timezone))}</div></div></a>`).join("") || '<p class="m">Καμία ακόμα.</p>'}
${url.searchParams.get("fix") === "rejected" ? '<p class="c" style="border-color:#c33"><b>Η διόρθωση ΔΕΝ αποθηκεύτηκε:</b> περιέχει ιατρικά, ταυτοποιητικά ή πληρωμής στοιχεία. Γράψτε μια γενική απάντηση χωρίς προσωπικά στοιχεία.</p>' : ""}<h2>Διορθώσεις απαντήσεων (${fixes.length})</h2>${fixes.map((x) => `<div class="c"><div class="t">${esc(x.question)}</div><div>${esc(x.answer)}</div><form method="post" class="row"><input type="hidden" name="id" value="${x.id}"><button class="gh" name="act" value="delfix">Διαγραφή</button></form></div>`).join("")}
<div class="c"><form method="post"><div class="t">Νέα διόρθωση</div><p class="m">Ερώτηση πελάτη και η σωστή απάντηση. Το bot την ακολουθεί από το επόμενο μήνυμα.</p>
<input name="q" placeholder="π.χ. Δέχεστε κάρτα;" required><p></p><textarea name="a" rows="3" placeholder="π.χ. Ναι, δεχόμαστε όλες τις κάρτες." required></textarea><div class="row"><button name="act" value="fix">Αποθήκευση</button></div></form></div>`);
  }

  const msgs = await db.history(env.DB, cfg.id, phone, 200);
  const c = await db.getContact(env.DB, cfg.id, phone);
  const fails = await db.failedDeliveriesFor(env.DB, cfg.id, phone);
  const lastQ = [...msgs].reverse().find((m) => m.role === "user")?.text || "";
  return page(`+${phone}`, `<p><a href="${base("/" + cfg.id)}">← Συνομιλίες</a></p><h1>${esc(c?.name || "+" + phone)} <span class="m">+${esc(phone)}</span></h1>
${fails.length ? `<div class="c"><div class="t">⚠️ Αποστολές που απέτυχαν (${fails.length})</div>${fails.map((d) => `<div class="m">${esc(d.kind)} · ${esc(d.error || "")} · ${esc(human(d.ts, cfg.timezone))}</div>`).join("")}</div>` : ""}
${msgs.map((m) => `<div class="msg ${esc(m.role)}">${esc(m.text)}<div class="m">${esc(human(m.ts, cfg.timezone))}</div></div>`).join("")}
<div class="c"><form method="post"><input type="hidden" name="phone" value="${esc(phone)}"><div class="t">Απάντηση ως άνθρωπος</div><p class="m">Το bot σταματά για 12 ώρες σε αυτόν τον πελάτη. Φτάνει μόνο αν ο πελάτης έγραψε τις τελευταίες 24 ώρες.</p><textarea name="text" rows="3" required></textarea><div class="row"><button name="act" value="send">Αποστολή</button></div></form>
<form method="post" class="row"><input type="hidden" name="phone" value="${esc(phone)}">${paused(c) ? '<button class="gh" name="act" value="resume">▶ Επανεκκίνηση bot</button>' : '<button class="gh" name="act" value="pause">⏸ Παύση bot</button>'}</form></div>
<div class="c"><form method="post"><div class="t">Διόρθωση λάθος απάντησης</div><input name="q" value="${esc(lastQ.slice(0, 300))}" required><p></p><textarea name="a" rows="3" placeholder="Η σωστή απάντηση" required></textarea><div class="row"><button name="act" value="fix">Αποθήκευση διόρθωσης</button></div></form></div>`);
}

const loginForm = (msg = "", status = 200) => page("VoithAI admin · σύνδεση", `<h1>VoithAI · σύνδεση</h1>${msg ? `<p class="m">${esc(msg)}</p>` : ""}<form method="post" action="/admin/login"><input type="password" name="key" autocomplete="current-password" placeholder="Κωδικός" required><div class="row"><button>Είσοδος</button></div></form>`, status);
