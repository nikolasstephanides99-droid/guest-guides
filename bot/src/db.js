// D1 storage. Minimisation: bookings keep name, phone, service and slot (the old `reason` column is kept for old rows only and is no longer written or shown).
import { findSensitive, safeDeliveryError } from "./privacy.js";
// Raw chat text lives in `messages` and is deleted after RETENTION_DAYS.

export const SCHEMA = [
  // P0-01: a customer's booking/reschedule proposal. Structured data only (no free text). Opened by the code after
  // validation, consumed exactly once by the customer's own button press. One open proposal per customer (DB-enforced).
  `CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, client TEXT NOT NULL, phone TEXT NOT NULL, type TEXT NOT NULL, service TEXT NOT NULL, name TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, original_id TEXT, status TEXT NOT NULL, ts INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS proposals_one_open ON proposals (client, phone) WHERE status='open'`,
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT, phone TEXT, role TEXT, text TEXT, wa_id TEXT UNIQUE, ts INTEGER)`,
  `CREATE INDEX IF NOT EXISTS messages_cp ON messages (client, phone, ts)`,
  `CREATE TABLE IF NOT EXISTS contacts (client TEXT, phone TEXT, name TEXT, lang TEXT, paused INTEGER DEFAULT 0, last_in INTEGER, PRIMARY KEY (client, phone))`,
  `CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, client TEXT, phone TEXT, name TEXT, service TEXT, reason TEXT, start INTEGER, end INTEGER, status TEXT, gcal_id TEXT, created INTEGER, reminded INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS bookings_cs ON bookings (client, start)`,
  `CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT, question TEXT, answer TEXT, ts INTEGER)`,
  // Every outbound WhatsApp send attempt and its real outcome (accepted / failed / sent / delivered / read).
  `CREATE TABLE IF NOT EXISTS deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT, phone TEXT, kind TEXT, ref TEXT, wa_id TEXT, status TEXT, error TEXT, ts INTEGER)`,
  `CREATE INDEX IF NOT EXISTS deliveries_wa ON deliveries (wa_id)`,
  `CREATE INDEX IF NOT EXISTS deliveries_cr ON deliveries (client, ref)`,
  // Reschedule requests: the NEW booking (new_id) replaces the OLD one (old_id) only when approved.
  // status: active (waiting) | done (approved, swapped) | void (rejected/cancelled/lost a race) | expired
  `CREATE TABLE IF NOT EXISTS replacements (new_id TEXT PRIMARY KEY, old_id TEXT NOT NULL, client TEXT NOT NULL, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', ts INTEGER, expires_at INTEGER NOT NULL)`,
  // At most ONE waiting replacement request per original booking (enforced by the database).
  `CREATE UNIQUE INDEX IF NOT EXISTS replacements_one_active ON replacements (old_id) WHERE status='active'`,
  // Fixed-window counters for rate limiting.
  `CREATE TABLE IF NOT EXISTS rate (k TEXT, w INTEGER, n INTEGER NOT NULL DEFAULT 0, ts INTEGER, PRIMARY KEY (k, w))`,
];

const ready = new WeakSet(); // per database object (a module-wide flag would skip a second database)
export async function init(db) {
  if (ready.has(db)) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  ready.add(db);
}

const now = () => Date.now();

// Returns false if this WhatsApp message id was already processed (Meta retries webhooks).
export async function logMessage(db, client, phone, role, text, waId = null) {
  const r = await db
    .prepare(`INSERT OR IGNORE INTO messages (client, phone, role, text, wa_id, ts) VALUES (?,?,?,?,?,?)`)
    .bind(client, phone, role, String(text).slice(0, 2000), waId, now())
    .run();
  return r.meta.changes > 0;
}

export async function history(db, client, phone, limit = 12) {
  const { results } = await db
    .prepare(`SELECT role, text, ts FROM messages WHERE client=? AND phone=? ORDER BY ts DESC, id DESC LIMIT ?`)
    .bind(client, phone, limit)
    .all();
  return results.reverse();
}

export async function getContact(db, client, phone) {
  return db.prepare(`SELECT * FROM contacts WHERE client=? AND phone=?`).bind(client, phone).first();
}

export async function upsertContact(db, client, phone, fields) {
  const c = (await getContact(db, client, phone)) || { name: null, lang: null, paused: 0, last_in: null };
  const n = { ...c, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== "")) };
  await db
    .prepare(`INSERT OR REPLACE INTO contacts (client, phone, name, lang, paused, last_in) VALUES (?,?,?,?,?,?)`)
    .bind(client, phone, n.name, n.lang, n.paused || 0, n.last_in)
    .run();
  return n;
}

// Atomic: one statement inserts the booking only if no pending/confirmed booking of this client overlaps it.
// Returns false when the slot is already taken (two customers racing for the same time: exactly one wins).
// excludeId: the customer's own booking that this one replaces; it must not block its own replacement.
const insertBookingStmt = (db, b, excludeId = null, mustReplace = null, created = now(), gate = null) =>
  db
    .prepare(`INSERT INTO bookings (id, client, phone, name, service, reason, start, end, status, gcal_id, created)
      SELECT ?,?,?,?,?,?,?,?,?,?,?
      WHERE NOT EXISTS (SELECT 1 FROM bookings WHERE client=? AND status IN ('pending','confirmed') AND start<? AND end>? AND id IS NOT ?)
      AND (? IS NULL OR (EXISTS (SELECT 1 FROM bookings WHERE id=? AND client=? AND phone=? AND status IN ('pending','confirmed'))
        AND NOT EXISTS (SELECT 1 FROM replacements WHERE new_id=? AND status='active')
        AND NOT EXISTS (SELECT 1 FROM bookings WHERE id=?)))${gate ? ` AND ${gate.sql}` : ""}`)
    .bind(b.id, b.client, b.phone, b.name, b.service, b.reason, b.start, b.end, b.status, b.gcal_id || null, created, b.client, b.end, b.start, excludeId,
      mustReplace, mustReplace, b.client, b.phone, mustReplace, b.id, ...(gate ? gate.args : []));
export async function addBooking(db, b, excludeId = null) {
  const r = await insertBookingStmt(db, b, excludeId).run();
  return r.meta.changes > 0;
}

// Atomic status change: only succeeds if the booking is currently in one of the `from` states.
export async function moveBooking(db, id, from, to, fields = {}) {
  const keys = Object.keys(fields);
  const r = await db
    .prepare(`UPDATE bookings SET status=?${keys.map((k) => `, ${k}=?`).join("")} WHERE id=? AND status IN (${from.map(() => "?").join(",")})`)
    .bind(to, ...keys.map((k) => fields[k]), id, ...from)
    .run();
  return r.meta.changes > 0;
}

// ---------- safe rescheduling ----------
export const REPLACEMENT_TTL_MS = 24 * 3600e3;

// ONE transaction (D1 batch): insert the replacement booking AND its request, or neither.
//  - the booking is inserted only if the slot is free (ignoring the original) AND the original is still active and
//    belongs to this client and phone;
//  - the request is inserted only if that booking exists; the unique index refuses a second active request for the
//    same original (the error rolls back the whole batch, so no orphan booking is left behind);
//  - a booking that is itself a WAITING replacement can never be rescheduled again (no chains A->B->C): the
//    insert refuses it inside the same transaction.
// Returns { ok } or { ok:false, reason: 'taken' | 'open' | 'nested' }.
export async function requestReplacement(db, b, oldId, ts = now(), proposalId = null, { auto = false } = {}) {
  let res;
  const gate = proposalId ? proposalGate(proposalId, b, "reschedule", ts, oldId) : null;
  try {
    res = await db.batch([
      insertBookingStmt(db, b, oldId, oldId, ts, gate),
      // The request is created only for the row the FIRST statement just inserted: same id, client, phone, times
      // and creation timestamp. A pre-existing booking (another business, another customer, or a replayed id)
      // can never match, even when the first statement inserted nothing. `changes()` (rows written by the statement
      // that ran just before, in the same transaction) must be exactly 1: if the first INSERT wrote nothing, this
      // one writes nothing, whatever the existing rows look like. Does not rely on UUID or timestamp uniqueness.
      db
        .prepare(`INSERT INTO replacements (new_id, old_id, client, phone, status, ts, expires_at)
          SELECT ?,?,?,?, 'active', ?, ? WHERE EXISTS (SELECT 1 FROM bookings WHERE id=? AND client=? AND phone=? AND status='pending' AND start=? AND end=? AND created=?) AND changes()=1`)
        .bind(b.id, oldId, b.client, b.phone, ts, ts + REPLACEMENT_TTL_MS, b.id, b.client, b.phone, b.start, b.end, ts),
      // with a proposal: it is consumed in the same transaction, and only if the request row was just written
      ...(proposalId ? [consumeStmt(db, b.client, b.phone, proposalId, ts)] : []),
      // AUTO mode: the swap (original cancelled, replacement confirmed) is part of the SAME transaction, so a failure
      // anywhere rolls back the request, the replacement booking and the proposal together (the button can be pressed again).
      ...(auto ? finalizeStatements(db, b.client, b.id, ts) : []),
    ]);
  } catch (e) {
    if (/UNIQUE|constraint/i.test(String(e.message))) return { ok: false, reason: "open" };
    throw e;
  }
  const ch = res.map((r) => r.meta.changes);
  const base = proposalId ? 3 : 2;
  if (ch[0] === 1 && ch[1] === 1 && (!proposalId || ch[2] === 1)) {
    if (!auto) return { ok: true };
    if (ch.slice(base, base + 3).every((x) => x === 1)) return { ok: true, swapped: true };
    if (ch[base] === 1) throw new Error("replacement swap inconsistent: " + ch.join(","));
    return { ok: true, swapped: false }; // request is active and waiting (recoverable: approval, retry of the swap, or expiry)
  }
  if (ch.slice(0, base).some((x) => x === 1)) throw new Error("replacement request inconsistent: " + ch.join(","));
  if (await db.prepare(`SELECT 1 x FROM replacements WHERE new_id=? AND status='active'`).bind(oldId).first()) return { ok: false, reason: "nested" };
  return { ok: false, reason: "taken" };
}

// Ending a waiting request is ONE transaction that moves the replacement booking AND its request together,
// and only while the request is still active (so approve / reject / cancel / expire can never both act).
// toRepl: 'void' | 'expired'; toBooking: 'rejected' | 'cancelled' | 'expired'. expiredBy: only if expires_at <= it.
// Returns true when this call ended the request. A failure rolls both statements back: nothing half-done, retry is safe.
export async function terminateReplacement(db, client, newId, toRepl, toBooking, { expiredBy = null } = {}) {
  const exp = expiredBy == null ? "" : " AND expires_at<=?";
  const ex = expiredBy == null ? [] : [expiredBy];
  const mine = `EXISTS (SELECT 1 FROM replacements WHERE new_id=? AND client=? AND status='active'${exp})`;
  const res = await db.batch([
    db.prepare(`UPDATE bookings SET status=? WHERE id=? AND client=? AND status='pending' AND phone=(SELECT phone FROM replacements WHERE new_id=? AND client=?) AND ${mine}`).bind(toBooking, newId, client, newId, client, newId, client, ...ex),
    db.prepare(`UPDATE replacements SET status=? WHERE new_id=? AND client=? AND status='active'${exp} AND EXISTS (SELECT 1 FROM bookings WHERE id=? AND client=? AND status=?)`).bind(toRepl, newId, client, ...ex, newId, client, toBooking),
  ]);
  return res[0].meta.changes === 1 && res[1].meta.changes === 1;
}

// Cancels a booking AND, in the same transaction, (a) the waiting replacement request of which it is the original
// (booking + request), and (b) its own request if it is itself a waiting replacement. A request created before the
// transaction is cascaded; one created after it is refused (the original is no longer active), so no state is left
// where the original is cancelled but a request is still waiting.
// Returns { ok } (ok = this call cancelled it) and { cascaded } (a waiting replacement was cancelled with it).
// With `via` ({ proposalId, phone, ts }) this is a CUSTOMER cancellation: it only happens if an OPEN, unexpired 'cancel'
// proposal of THIS tenant + phone points at this very booking, the booking belongs to that phone, and the proposal is
// consumed in the same transaction (single use). Without `via` (owner page / owner button / automatic) nothing changes.
export async function cancelBooking(db, client, id, via = null) {
  const gone = `EXISTS (SELECT 1 FROM bookings WHERE id=? AND status='cancelled')`; // (ids are globally unique; every statement is also client-scoped)
  const gate = via ? ` AND phone=? AND EXISTS (SELECT 1 FROM proposals WHERE id=? AND client=? AND phone=? AND type='cancel' AND status='open' AND expires_at>? AND original_id=?)` : "";
  const head = [db.prepare(`UPDATE bookings SET status='cancelled' WHERE id=? AND client=? AND status IN ('pending','confirmed')${gate}`).bind(...[id, client, ...(via ? [via.phone, via.proposalId, client, via.phone, via.ts ?? now(), id] : [])])];
  if (via) head.push(db.prepare(`UPDATE proposals SET status='consumed' WHERE id=? AND client=? AND phone=? AND type='cancel' AND status='open' AND changes()=1`).bind(via.proposalId, client, via.phone));
  const res = await db.batch([
    ...head,
    db.prepare(`UPDATE bookings SET status='cancelled' WHERE client=? AND status='pending' AND id IN (SELECT new_id FROM replacements WHERE old_id=? AND client=? AND status='active') AND phone=(SELECT phone FROM bookings WHERE id=? AND client=?) AND ${gone}`).bind(client, id, client, id, client, id),
    db.prepare(`UPDATE replacements SET status='void' WHERE client=? AND old_id=? AND status='active' AND ${gone}`).bind(client, id, id),
    db.prepare(`UPDATE replacements SET status='void' WHERE client=? AND new_id=? AND status='active' AND ${gone}`).bind(client, id, id),
  ]);
  const ch = res.map((r) => r.meta.changes);
  if (via) { if (ch[0] !== ch[1]) throw new Error("cancel consume inconsistent: " + ch.join(",")); ch.splice(1, 1); } // keep the usual indices
  let cascadedId = null;
  if (ch[0] === 1 && ch[1] === 1) cascadedId = (await db.prepare(`SELECT new_id FROM replacements WHERE client=? AND old_id=? AND status='void' ORDER BY ts DESC LIMIT 1`).bind(client, id).first())?.new_id ?? null;
  return { ok: ch[0] === 1, cascaded: ch[1] === 1, cascadedId };
}

export async function replacementForNew(db, client, newId) {
  return db.prepare(`SELECT * FROM replacements WHERE client=? AND new_id=?`).bind(client, newId).first();
}

// A booking looked up for ONE business: another business's booking is never returned.
export async function getBookingOf(db, client, id) {
  return db.prepare(`SELECT * FROM bookings WHERE client=? AND id=?`).bind(client, id).first();
}

export async function activeReplacementForOld(db, client, oldId) {
  return db.prepare(`SELECT * FROM replacements WHERE client=? AND old_id=? AND status='active'`).bind(client, oldId).first();
}

export async function activeReplacementNewIds(db, client) {
  const { results } = await db.prepare(`SELECT new_id FROM replacements WHERE client=? AND status='active'`).bind(client).all();
  return new Set(results.map((r) => r.new_id));
}
// new_id -> start of the ORIGINAL appointment it would replace (business page: the owner must see what is being moved). Tenant-scoped on both sides.
export async function activeReplacementOriginalStarts(db, client) {
  const { results } = await db.prepare(`SELECT r.new_id, o.start FROM replacements r JOIN bookings o ON o.id=r.old_id AND o.client=r.client WHERE r.client=? AND r.status='active'`).bind(client).all();
  return new Map(results.map((r) => [r.new_id, r.start]));
}

export async function staleReplacements(db, ts = now()) {
  const { results } = await db.prepare(`SELECT * FROM replacements WHERE status='active' AND expires_at<=? LIMIT 50`).bind(ts).all();
  return results;
}

// Approve = one transaction (D1 batch). Statement 1 claims the request ONLY if it is still active, NOT expired, the
// replacement is still pending AND the original is still active; statements 2 and 3 act only on a claimed request.
// A statement whose condition no longer holds changes nothing, so no partial swap is possible; if any statement
// raises an error the whole batch is rolled back.
// Returns { ok:true } or { ok:false, reason: 'expired' | 'original_gone' | 'stale' }.
const finalizeStatements = (db, client, newId, ts) => {
  // every condition is scoped to ONE business and ONE customer: request, replacement and original must all agree
  const r = `replacements`;
  const newOk = `EXISTS (SELECT 1 FROM bookings n WHERE n.id=${r}.new_id AND n.client=${r}.client AND n.phone=${r}.phone AND n.status='pending')`;
  const oldOk = `EXISTS (SELECT 1 FROM bookings o WHERE o.id=${r}.old_id AND o.client=${r}.client AND o.phone=${r}.phone AND o.status IN ('pending','confirmed'))`;
  const doneOf = `EXISTS (SELECT 1 FROM replacements x WHERE x.new_id=? AND x.client=? AND x.status='done')`;
  const newPending = `EXISTS (SELECT 1 FROM bookings WHERE id=? AND client=? AND status='pending')`;
  return [
    db.prepare(`UPDATE replacements SET status='done' WHERE new_id=? AND client=? AND status='active' AND expires_at>? AND ${newOk} AND ${oldOk}`).bind(newId, client, ts),
    db.prepare(`UPDATE bookings SET status='cancelled' WHERE client=? AND id=(SELECT old_id FROM replacements WHERE new_id=? AND client=?) AND status IN ('pending','confirmed') AND ${doneOf} AND ${newPending}`).bind(client, newId, client, newId, client, newId, client),
    db.prepare(`UPDATE bookings SET status='confirmed' WHERE id=? AND client=? AND status='pending' AND ${doneOf}`).bind(newId, client, newId, client),
  ];
};
export async function finalizeReplacement(db, client, newId, ts = now()) {
  const res = await db.batch(finalizeStatements(db, client, newId, ts));
  const ch = res.map((x) => x.meta.changes);
  if (ch[0] === 1 && ch[1] === 1 && ch[2] === 1) return { ok: true };
  // Not reachable if the conditions above hold (they are checked inside one transaction); never leave a half state.
  if (ch[0] === 1) throw new Error("replacement swap inconsistent: " + ch.join(","));
  const rep = await replacementForNew(db, client, newId);
  if (rep?.status === "active" && rep.expires_at <= ts) return { ok: false, reason: "expired" };
  if (rep?.status === "active") return { ok: false, reason: "original_gone" };
  return { ok: false, reason: "stale" };
}

// Owner REJECTS a still-pending ordinary booking AND, in the same transaction, the waiting replacement request
// of which it is the original (booking + request). Same guarantees as cancelBooking: a request created before the
// transaction is cascaded, one created after it is refused (the original is no longer active).
// Returns { ok } (this call rejected it) and { cascaded }.
export async function rejectBooking(db, client, id) {
  const gone = `EXISTS (SELECT 1 FROM bookings WHERE id=? AND client=? AND status='rejected')`;
  const res = await db.batch([
    db.prepare(`UPDATE bookings SET status='rejected' WHERE id=? AND client=? AND status='pending'`).bind(id, client),
    db.prepare(`UPDATE bookings SET status='cancelled' WHERE client=? AND status='pending' AND id IN (SELECT new_id FROM replacements WHERE old_id=? AND client=? AND status='active') AND phone=(SELECT phone FROM bookings WHERE id=? AND client=?) AND ${gone}`).bind(client, id, client, id, client, id, client),
    db.prepare(`UPDATE replacements SET status='void' WHERE client=? AND old_id=? AND status='active' AND ${gone}`).bind(client, id, id, client),
  ]);
  const ch = res.map((r) => r.meta.changes);
  return { ok: ch[0] === 1, cascaded: ch[1] === 1 };
}

// Cancelled/rejected/expired bookings whose Google Calendar event still has to be deleted (retried hourly).
export async function undeletedEvents(db, client, limit = 20) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE client=? AND status IN ('cancelled','rejected','expired') AND gcal_id IS NOT NULL AND created>? ORDER BY created DESC LIMIT ?`)
    .bind(client, now() - 30 * 864e5, limit)
    .all();
  return results;
}

// Confirmed future bookings that never reached the Google Calendar (created recently), for the hourly retry.
export async function unsyncedBookings(db, client, limit = 20) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE client=? AND status='confirmed' AND gcal_id IS NULL AND start>? AND created>? ORDER BY start LIMIT ?`)
    .bind(client, now(), now() - 7 * 864e5, limit)
    .all();
  return results;
}

// ---------- delivery log ----------
export async function logDelivery(db, d) {
  await db
    .prepare(`INSERT INTO deliveries (client, phone, kind, ref, wa_id, status, error, ts) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(d.client, d.phone, d.kind, d.ref || null, d.wa_id || null, d.status, safeDeliveryError(d.error), now())
    .run();
}

const RANK = { accepted: 1, sent: 2, delivered: 3, read: 4 };
// Meta status webhooks can arrive out of order: never downgrade, and "failed" always wins over "sent".
// Tenant-scoped on BOTH the lookup and the update: a receipt that arrives for one business can never touch another's row.
export async function setDeliveryStatus(db, client, waId, status, error = null) {
  if (typeof client !== "string" || !client) return false;
  const row = await db.prepare(`SELECT id, status FROM deliveries WHERE wa_id=? AND client=?`).bind(waId, client).first();
  if (!row) return false;
  if (status !== "failed" && (RANK[status] || 0) <= (RANK[row.status] || 0)) return false;
  await db.prepare(`UPDATE deliveries SET status=?, error=COALESCE(?, error) WHERE id=? AND client=?`).bind(String(status).slice(0, 20), safeDeliveryError(error), row.id, client).run();
  return true;
}

// Failed sends the business must know about (last 7 days): which booking, which kind, to whom.
export async function failedDeliveries(db, client, kindLike) {
  const { results } = await db
    .prepare(`SELECT d.kind, d.ref, d.phone, d.error, d.ts, b.name, b.start, b.status AS bstatus FROM deliveries d LEFT JOIN bookings b ON b.id=d.ref
      WHERE d.client=? AND d.status='failed' AND d.kind LIKE ? AND d.ts>? ORDER BY d.ts DESC LIMIT 50`)
    .bind(client, kindLike, now() - 7 * 864e5)
    .all();
  return results;
}

export async function failedDeliveriesFor(db, client, phone) {
  const { results } = await db
    .prepare(`SELECT kind, ref, error, ts FROM deliveries WHERE client=? AND phone=? AND status='failed' ORDER BY ts DESC LIMIT 20`)
    .bind(client, phone)
    .all();
  return results;
}

// ---------- rate limiting (fixed window; one atomic upsert per hit) ----------
export async function hit(db, key, windowMs, limit, nowTs = now()) {
  const w = Math.floor(nowTs / windowMs);
  const { results } = await db
    .prepare(`INSERT INTO rate (k, w, n, ts) VALUES (?,?,1,?) ON CONFLICT(k, w) DO UPDATE SET n=n+1, ts=excluded.ts RETURNING n`)
    .bind(`${key}|${windowMs}`, w, nowTs)
    .all();
  const n = results[0]?.n ?? 1;
  return { n, allowed: n <= limit, first: n === limit + 1 };
}

export async function getBooking(db, id) {
  return db.prepare(`SELECT * FROM bookings WHERE id=?`).bind(id).first();
}

export async function setBooking(db, id, fields) {
  const keys = Object.keys(fields);
  await db
    .prepare(`UPDATE bookings SET ${keys.map((k) => `${k}=?`).join(", ")} WHERE id=?`)
    .bind(...keys.map((k) => fields[k]), id)
    .run();
}

// Active (pending/confirmed) bookings in a time range, for slot calculation.
export async function activeBookings(db, client, from, to) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE client=? AND status IN ('pending','confirmed') AND end>? AND start<? ORDER BY start`)
    .bind(client, from, to)
    .all();
  return results;
}

export async function phoneBookings(db, client, phone) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE client=? AND phone=? AND status IN ('pending','confirmed') AND start>? ORDER BY start`)
    .bind(client, phone, now())
    .all();
  return results;
}

export async function upcoming(db, client, days = 30) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE client=? AND start>? AND start<? AND status IN ('pending','confirmed') ORDER BY status='confirmed', start`)
    .bind(client, now() - 3600e3, now() + days * 864e5)
    .all();
  return results;
}

export async function corrections(db, client) {
  const { results } = await db.prepare(`SELECT * FROM corrections WHERE client=? ORDER BY id`).bind(client).all();
  return results;
}

// Owner corrections are written by hand but can still contain patient details. A correction with recognised medical / ID /
// payment content is NOT stored (returns false). Approved business wording belongs in the client config (info/faq), not here.
export async function addCorrection(db, client, question, answer) {
  if (findSensitive(`${question} ${answer}`).length) return false;
  await db.prepare(`INSERT INTO corrections (client, question, answer, ts) VALUES (?,?,?,?)`).bind(client, question.slice(0, 300), answer.slice(0, 600), now()).run();
  return true;
}

export async function deleteCorrection(db, client, id) {
  await db.prepare(`DELETE FROM corrections WHERE id=? AND client=?`).bind(id, client).run();
}

export async function conversations(db, client) {
  const { results } = await db
    .prepare(`SELECT m.phone, MAX(m.ts) AS ts, COUNT(*) AS n, c.name, c.paused FROM messages m LEFT JOIN contacts c ON c.client=m.client AND c.phone=m.phone WHERE m.client=? GROUP BY m.phone ORDER BY ts DESC LIMIT 200`)
    .bind(client)
    .all();
  return results;
}

// Hourly cleanup: chats older than retention; finished bookings older than retention.
// ---------- P0-01 proposals ----------
export const PROPOSAL_TTL_MS = 15 * 60e3;
// The booking about to be created must match the open proposal field by field (and be unexpired, for this tenant + phone).
const proposalGate = (id, b, type, ts, originalId = null) => ({
  sql: `EXISTS (SELECT 1 FROM proposals WHERE id=? AND client=? AND phone=? AND type=? AND status='open' AND expires_at>? AND service=? AND name=? AND start=? AND end=? AND COALESCE(original_id,'')=?)`,
  args: [id, b.client, b.phone, type, ts, b.service, b.name, b.start, b.end, originalId || ""],
});
// Marks the proposal consumed, but only if the statement that ran just before (the booking / request insert) wrote a row.
const consumeStmt = (db, client, phone, id, ts) =>
  db.prepare(`UPDATE proposals SET status='consumed' WHERE id=? AND client=? AND phone=? AND status='open' AND expires_at>? AND changes()=1`).bind(id, client, phone, ts);

// One transaction: any older open proposal of this customer is cancelled, then the new one is opened.
export async function createProposal(db, p, ts = now()) {
  const id = crypto.randomUUID(); // unpredictable; the button id is derived from it
  await db.batch([
    db.prepare(`UPDATE proposals SET status='cancelled' WHERE client=? AND phone=? AND status='open'`).bind(p.client, p.phone),
    db.prepare(`INSERT INTO proposals (id, client, phone, type, service, name, start, end, original_id, status, ts, expires_at) VALUES (?,?,?,?,?,?,?,?,?, 'open', ?, ?)`)
      .bind(id, p.client, p.phone, p.type, p.service, p.name, p.start, p.end, p.original_id || null, ts, ts + PROPOSAL_TTL_MS),
  ]);
  return id;
}
// Scoped to tenant AND verified sender: another tenant's or another customer's proposal is simply not found.
export async function getProposal(db, client, phone, id) {
  return db.prepare(`SELECT * FROM proposals WHERE client=? AND phone=? AND id=?`).bind(client, phone, id).first();
}
export async function openProposalFor(db, client, phone, ts = now()) {
  return db.prepare(`SELECT * FROM proposals WHERE client=? AND phone=? AND status='open' AND expires_at>?`).bind(client, phone, ts).first();
}
// open -> cancelled | expired. True only for the call that closed it.
export async function closeProposal(db, client, phone, id, to) {
  const r = await db.prepare(`UPDATE proposals SET status=? WHERE id=? AND client=? AND phone=? AND status='open'`).bind(to, id, client, phone).run();
  return r.meta.changes === 1;
}
// Consume + create a NEW booking in one transaction. Either both happen or neither (a failure rolls both back, the
// proposal stays open and the customer can press the button again). Returns { ok } or { ok:false, reason:'taken' }.
export async function consumeBookProposal(db, proposalId, b, ts = now()) {
  const res = await db.batch([
    insertBookingStmt(db, b, null, null, ts, proposalGate(proposalId, b, "book", ts)),
    consumeStmt(db, b.client, b.phone, proposalId, ts),
  ]);
  const ch = res.map((r) => r.meta.changes);
  if (ch[0] === 1 && ch[1] === 1) return { ok: true };
  if (ch[0] === 1 || ch[1] === 1) throw new Error("proposal consume inconsistent: " + ch.join(","));
  return { ok: false, reason: "taken" };
}

export async function purge(db, retentionDays) {
  // an invalid / missing / zero / negative setting must never mean "keep nothing" or "keep forever": fall back to 30 days
  const days = Number.isFinite(Number(retentionDays)) && Number(retentionDays) >= 1 ? Number(retentionDays) : 30;
  const cut = now() - days * 864e5;
  await db.batch([
    db.prepare(`DELETE FROM messages WHERE ts<?`).bind(cut),
    db.prepare(`DELETE FROM bookings WHERE end<?`).bind(cut),
    // per business: another business's booking with the same phone number must not keep this business's contact alive
    db.prepare(`DELETE FROM contacts WHERE last_in<? AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.client=contacts.client AND b.phone=contacts.phone)`).bind(cut),
    db.prepare(`DELETE FROM deliveries WHERE ts<?`).bind(cut),
    db.prepare(`DELETE FROM replacements WHERE ts<? AND status<>'active'`).bind(cut),
    db.prepare(`DELETE FROM rate WHERE ts<?`).bind(now() - 2 * 864e5),
    db.prepare(`DELETE FROM proposals WHERE expires_at<?`).bind(now() - 864e5), // expired/closed proposals are not kept
  ]);
}

export async function dueReminders(db, from, to) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE status='confirmed' AND reminded=0 AND start>=? AND start<?`)
    .bind(from, to)
    .all();
  return results;
}
