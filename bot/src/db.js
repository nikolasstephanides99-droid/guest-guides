// D1 storage. GDPR: we keep only name, phone, slot and a short reason in bookings.
// Raw chat text lives in `messages` and is deleted after RETENTION_DAYS.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT, phone TEXT, role TEXT, text TEXT, wa_id TEXT UNIQUE, ts INTEGER)`,
  `CREATE INDEX IF NOT EXISTS messages_cp ON messages (client, phone, ts)`,
  `CREATE TABLE IF NOT EXISTS contacts (client TEXT, phone TEXT, name TEXT, lang TEXT, paused INTEGER DEFAULT 0, last_in INTEGER, PRIMARY KEY (client, phone))`,
  `CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, client TEXT, phone TEXT, name TEXT, service TEXT, reason TEXT, start INTEGER, end INTEGER, status TEXT, gcal_id TEXT, created INTEGER, reminded INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS bookings_cs ON bookings (client, start)`,
  `CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY AUTOINCREMENT, client TEXT, question TEXT, answer TEXT, ts INTEGER)`,
];

let ready = false;
export async function init(db) {
  if (ready) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  ready = true;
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

export async function addBooking(db, b) {
  await db
    .prepare(`INSERT INTO bookings (id, client, phone, name, service, reason, start, end, status, gcal_id, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(b.id, b.client, b.phone, b.name, b.service, b.reason, b.start, b.end, b.status, b.gcal_id || null, now())
    .run();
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

export async function addCorrection(db, client, question, answer) {
  await db.prepare(`INSERT INTO corrections (client, question, answer, ts) VALUES (?,?,?,?)`).bind(client, question.slice(0, 300), answer.slice(0, 600), now()).run();
}

export async function deleteCorrection(db, id) {
  await db.prepare(`DELETE FROM corrections WHERE id=?`).bind(id).run();
}

export async function conversations(db, client) {
  const { results } = await db
    .prepare(`SELECT m.phone, MAX(m.ts) AS ts, COUNT(*) AS n, c.name, c.paused FROM messages m LEFT JOIN contacts c ON c.client=m.client AND c.phone=m.phone WHERE m.client=? GROUP BY m.phone ORDER BY ts DESC LIMIT 200`)
    .bind(client)
    .all();
  return results;
}

// Hourly cleanup: chats older than retention; finished bookings older than retention.
export async function purge(db, retentionDays) {
  const cut = now() - retentionDays * 864e5;
  await db.batch([
    db.prepare(`DELETE FROM messages WHERE ts<?`).bind(cut),
    db.prepare(`DELETE FROM bookings WHERE end<?`).bind(cut),
    db.prepare(`DELETE FROM contacts WHERE last_in<? AND phone NOT IN (SELECT phone FROM bookings)`).bind(cut),
  ]);
}

export async function dueReminders(db, from, to) {
  const { results } = await db
    .prepare(`SELECT * FROM bookings WHERE status='confirmed' AND reminded=0 AND start>=? AND start<?`)
    .bind(from, to)
    .all();
  return results;
}
