// Guards the staging templates: valid once placeholders are filled, no production identifier, synthetic gym works end to end.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const toml = read("../staging/wrangler.staging.toml.template"), json = read("../staging/staging-gym.client.json.template"), check = read("../staging/STAGING-SETUP-CHECKLIST.md");
const prodToml = read("../wrangler.toml");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ✓ " + name); };

ok("staging Worker and database names differ from production; placeholders present; no real id", () => {
  assert.match(toml, /^name = "voithai-bot-staging"/m); assert.match(prodToml, /^name = "voithai-bot"/m);
  assert.match(toml, /database_name = "voithai-staging-gym"/); assert.doesNotMatch(toml, /database_name = "voithai"\s/);
  assert.match(toml, /database_id = "<STAGING-D1-DATABASE-ID>"/); assert.doesNotMatch(toml, /database_id = "[0-9a-f]{8}-/);
  assert.match(toml, /WA_PHONE_ID/); assert.match(toml, /AI_PROVIDER = "workers-ai"/);
});
ok("no production identifier (number, names) in any staging file", () => {
  for (const t of [toml, json, check]) { assert.doesNotMatch(t, /96351119|357\s?96/); assert.doesNotMatch(t, /dental-sample|Οδοντιατρείο Παράδειγμα/); }
});
ok("client template: valid JSON with placeholders only for ids; synthetic gym with 3 languages and required fields", () => {
  const c = JSON.parse(json); assert.equal(c.id, "staging-gym");
  for (const k of ["wa_phone_id", "owner_phone", "gcal_id"]) assert.match(c[k], /^<[A-Z-]+>$/, k);
  for (const k of ["name", "ai_disclosure", "handoff_text"]) for (const l of ["el", "en", "ru"]) assert.ok(c[k][l], `${k}.${l}`);
  assert.ok(c.services.length >= 3 && c.services.every((s) => s.id && s.minutes > 0 && s.name.el && s.name.en && s.name.ru));
  assert.ok(Object.keys(c.hours).length === 7);
});
ok("checklist names the required pieces", () => {
  for (const w of ["WA_PHONE_ID", "voithai-bot-staging", "voithai-staging-gym", "Meta", "test app", "Google Calendar", "bot/wrangler.toml", "answers nobody"]) assert.ok(check.includes(w) || check.toLowerCase().includes(w.toLowerCase()), w);
});

console.log(`\nStaging template tests: ${n}/${n} passed`);
