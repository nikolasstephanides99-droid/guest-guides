// Time helpers (business local time zone) and free-slot calculation.

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// Local wall-clock parts of a UTC timestamp in a time zone.
export function parts(ts, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, wd: p.weekday.slice(0, 3).toLowerCase() };
}

const pad = (n) => String(n).padStart(2, "0");

// "YYYY-MM-DDTHH:MM" local -> UTC ms.
export function localToTs(str, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(str || "");
  if (!m) return null;
  const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ts = want;
  for (let i = 0; i < 2; i++) {
    const p = parts(ts, tz);
    ts += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  }
  return ts;
}

// STRICT "YYYY-MM-DDTHH:MM" -> UTC ms, or null. The whole string must match (no trailing text), the calendar date must
// exist (no Feb 30), hour 0-23, minute 0-59, and the result must round-trip to the same local wall-clock time in the
// business time zone (a local time skipped by a DST change does not exist and is refused).
export function strictLocalToTs(str, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(typeof str === "string" ? str : "");
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  const ts = localToTs(str, tz);
  return ts !== null && tsToLocal(ts, tz) === str ? ts : null;
}

export function tsToLocal(ts, tz) {
  const p = parts(ts, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}`;
}

const LOCALE = { el: "el-GR", en: "en-GB", ru: "ru-RU" };
export function human(ts, tz, lang = "el") {
  return new Intl.DateTimeFormat(LOCALE[lang] || "el-GR", {
    timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(ts));
}

const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

// All bookable slot starts (UTC ms) between now and booking_days, excluding busy intervals.
// busy: [{start, end}] in UTC ms.
export function freeSlots(cfg, busy, nowTs = Date.now(), minutes = cfg.slot_minutes) {
  const tz = cfg.timezone;
  const step = cfg.slot_minutes * 60e3;
  const dur = minutes * 60e3;
  const earliest = nowTs + (cfg.min_notice_hours || 0) * 3600e3;
  const out = [];
  const t = parts(nowTs, tz);
  const noon = localToTs(`${t.y}-${pad(t.m)}-${pad(t.d)}T12:00`, tz); // noon steps survive DST
  for (let i = 0; i <= (cfg.booking_days || 14); i++) {
    const p = parts(noon + i * 864e5, tz);
    const date = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    if ((cfg.closed_dates || []).includes(date)) continue;
    for (const range of cfg.hours[p.wd] || []) {
      const [a, b] = range.split("-");
      const open = localToTs(`${date}T${a}`, tz);
      const close = open + (toMin(b) - toMin(a)) * 60e3;
      for (let s = open; s + dur <= close; s += step) {
        if (s < earliest) continue;
        if (busy.some((x) => s < x.end && s + dur > x.start)) continue;
        out.push(s);
      }
    }
  }
  return out;
}

// Compact list for the prompt: one line per day, "Tue 2026-12-02: 09:00 09:30 ...".
export function slotsForPrompt(slots, tz, maxDays = 7, maxPerDay = 12) {
  const byDay = new Map();
  for (const s of slots) {
    const l = tsToLocal(s, tz);
    const d = l.slice(0, 10);
    if (!byDay.has(d)) { if (byDay.size >= maxDays) break; byDay.set(d, []); }
    const arr = byDay.get(d);
    if (arr.length < maxPerDay) arr.push(l.slice(11));
  }
  return [...byDay].map(([d, t]) => {
    const wd = DAYS[new Date(d + "T12:00:00Z").getUTCDay()];
    return `${wd} ${d}: ${t.join(" ")}`;
  }).join("\n") || "(no free slots in the next days)";
}

// Customer-facing list in their language: "Δευτέρα 1/12: 09:00, 09:30".
export function slotsForCustomer(slots, tz, lang = "el", maxDays = 3, maxPerDay = 6) {
  const byDay = new Map();
  for (const s of slots) {
    const d = tsToLocal(s, tz).slice(0, 10);
    if (!byDay.has(d)) { if (byDay.size >= maxDays) break; byDay.set(d, { ts: s, t: [] }); }
    const x = byDay.get(d);
    if (x.t.length < maxPerDay) x.t.push(tsToLocal(s, tz).slice(11));
  }
  const f = new Intl.DateTimeFormat(LOCALE[lang] || "el-GR", { timeZone: tz, weekday: "long", day: "numeric", month: "numeric" });
  return [...byDay.values()].map((x) => `${f.format(new Date(x.ts))}: ${x.t.join(", ")}`).join("\n");
}
