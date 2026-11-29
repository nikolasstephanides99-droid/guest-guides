// Google Calendar via a service account (free). The business shares its calendar
// with the service account e-mail ("Make changes to events").
let cached = { token: null, exp: 0 };

const b64url = (buf) =>
  btoa(typeof buf === "string" ? buf : String.fromCharCode(...new Uint8Array(buf))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

async function token(env) {
  if (cached.token && Date.now() < cached.exp - 60e3) return cached.token;
  const sa = JSON.parse(env.GOOGLE_SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/calendar", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${head}.${claim}.${b64url(sig)}`,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Google token: " + JSON.stringify(j));
  cached = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

export const enabled = (env, cfg) => Boolean(cfg.gcal_id && env.GOOGLE_SA_JSON);

async function call(env, path, method = "GET", body) {
  const r = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(env)}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return {};
  const j = await r.json();
  if (!r.ok) throw new Error(`Calendar ${method} ${path}: ${r.status} ${JSON.stringify(j.error)}`);
  return j;
}

// Busy intervals [{start, end}] (UTC ms) from the business calendar.
export async function busy(env, cfg, from, to) {
  const j = await call(env, "/freeBusy", "POST", {
    timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: [{ id: cfg.gcal_id }],
  });
  return (j.calendars?.[cfg.gcal_id]?.busy || []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
}

export async function createEvent(env, cfg, b, title) {
  const j = await call(env, `/calendars/${encodeURIComponent(cfg.gcal_id)}/events`, "POST", {
    summary: title,
    description: `Τηλ: +${b.phone}\n${b.reason || ""}\n(VoithAI)`,
    start: { dateTime: new Date(b.start).toISOString() },
    end: { dateTime: new Date(b.end).toISOString() },
  });
  return j.id;
}

export async function deleteEvent(env, cfg, eventId) {
  await call(env, `/calendars/${encodeURIComponent(cfg.gcal_id)}/events/${encodeURIComponent(eventId)}`, "DELETE");
}
