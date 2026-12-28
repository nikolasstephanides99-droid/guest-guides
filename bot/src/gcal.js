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
// A calendar is CONFIGURED when the business has a calendar id. Configured but unusable (credentials missing) is an
// error for availability: bookings must not be confirmed without being able to check the calendar. No calendar id at
// all = DB-only operation, unchanged.
export const configured = (cfg) => Boolean(cfg.gcal_id);

// "2026-12-29T09:00:00Z" style interval: both ends must parse and end must be after start.
const interval = (start, end, what) => {
  const s = typeof start === "string" ? Date.parse(start) : NaN, e = typeof end === "string" ? Date.parse(end) : NaN;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new Error(`Calendar returned an invalid ${what} interval`);
  return { start: s, end: e };
};

async function call(env, path, method = "GET", body) {
  const r = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(env)}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Calendar ${method} ${path}: ${r.status} ${JSON.stringify(j.error)}`), { status: r.status });
  return j;
}

// Network errors, 429 and 5xx are worth one more try; other 4xx will not change.
const transient = (e) => e.status === undefined || e.status === 429 || e.status >= 500;
async function retryOnce(fn) {
  try { return await fn(); } catch (e) { if (!transient(e)) throw e; return fn(); }
}

// Deterministic event id from the booking id (Google allows a-v and 0-9, 5+ chars): a retry can never create a second event.
export const eventId = (bookingId) => "vb" + String(bookingId).toLowerCase().replace(/[^0-9a-v]/g, "");

// Busy intervals [{start, end}] (UTC ms) from the business calendar.
export async function busy(env, cfg, from, to) {
  const j = await retryOnce(() => call(env, "/freeBusy", "POST", {
    timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: [{ id: cfg.gcal_id }],
  }));
  // HTTP 200 does not mean the calendar was read: Google reports per-calendar problems in calendars[id].errors.
  // Anything but a complete, well-formed answer for THIS calendar throws (the caller fails closed).
  const c = j?.calendars?.[cfg.gcal_id];
  if (!c || typeof c !== "object") throw new Error("Calendar answer has no entry for the configured calendar");
  if (c.errors !== undefined) throw new Error("Calendar reported errors for the configured calendar: " + JSON.stringify(c.errors).slice(0, 200));
  if (!Array.isArray(c.busy)) throw new Error("Calendar answer has no busy list");
  return c.busy.map((b) => interval(b?.start, b?.end, "busy"));
}

// Busy intervals like busy(), but ignoring the single event whose ID is `skipEventId` (the original booking's own
// event during a reschedule). Uses events.list because freeBusy carries no event identity. Fails safely:
// a read error, or more events than fit one page, throws instead of guessing.
export async function busyExcludingEvent(env, cfg, from, to, skipEventId) {
  const q = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: "true", showDeleted: "false", maxResults: "250" });
  const j = await retryOnce(() => call(env, `/calendars/${encodeURIComponent(cfg.gcal_id)}/events?${q}`, "GET"));
  if (j.nextPageToken) throw new Error("Calendar has too many events to exclude one safely");
  if (!j || !Array.isArray(j.items)) throw new Error("Calendar events answer is malformed");
  const at = (x) => (typeof x?.dateTime === "string" ? x.dateTime : typeof x?.date === "string" ? x.date : undefined);
  return j.items
    .filter((e) => e && typeof e === "object" && e.id !== skipEventId && e.status !== "cancelled" && e.transparency !== "transparent")
    .map((e) => interval(at(e.start), at(e.end), "event")); // a malformed event throws instead of being ignored
}

// Idempotent: the event id is derived from the booking id, so a retry (or the hourly sync) that hits
// "409 already exists" means the first attempt did succeed. Throws only on a real failure.
export async function createEvent(env, cfg, b, title) {
  const id = eventId(b.id);
  try {
    const j = await retryOnce(() => call(env, `/calendars/${encodeURIComponent(cfg.gcal_id)}/events`, "POST", {
      id,
      summary: title,
      description: `Τηλ: +${b.phone}\n(VoithAI)`, // no free-text reason is ever written to the calendar
      start: { dateTime: new Date(b.start).toISOString() },
      end: { dateTime: new Date(b.end).toISOString() },
    }));
    return j.id || id;
  } catch (e) {
    if (e.status === 409) return id;
    throw e;
  }
}

export async function deleteEvent(env, cfg, evId) {
  try {
    await retryOnce(() => call(env, `/calendars/${encodeURIComponent(cfg.gcal_id)}/events/${encodeURIComponent(evId)}`, "DELETE"));
  } catch (e) {
    if (e.status !== 404 && e.status !== 410) throw e; // already gone = done
  }
}
