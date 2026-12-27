// Runs the 60 simulated customers against the deployed bot and writes a report.
// node sim/run.mjs https://voithai-bot.XXX.workers.dev SIM_KEY out.md [from] [to]
// SIM_KEY is the Worker secret of the same name (the /sim endpoint is off while it is unset). The key travels in a header, never in the URL.
import { writeFileSync } from "node:fs";
const [base, key, outFile = "sim-report.md", from = 0, to = 60] = process.argv.slice(2);
const results = [];
for (let i = +from; i < +to; i += 5) {
  const r = await fetch(`${base}/sim?from=${i}&n=5`, { method: "POST", headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) { console.error("HTTP", r.status, await r.text()); break; }
  const j = await r.json();
  results.push(...j.results);
  console.log(`${i + j.results.length}/${to}: ${j.results.map((x) => (x.pass ? "✓" : "✗") + x.id).join(" ")}`);
}
const ok = results.filter((r) => r.pass).length;
const md = [`# VoithAI bot: simulated customers`, ``, `Passed: **${ok}/${results.length}** (${Math.round((100 * ok) / Math.max(1, results.length))}%) · ${new Date().toISOString()}`, ``];
for (const r of results) {
  md.push(`## ${r.pass ? "✅" : "❌"} ${r.id} (${r.kind}, ${r.lang})`);
  for (const [k, v] of Object.entries(r.checks)) md.push(`- **${k}**: ${v}`);
  if (r.bookings.length) md.push(`- bookings: ${r.bookings.map((b) => `${b.when} ${b.service} «${b.reason}» ${b.status}`).join("; ")}`);
  md.push(`- handoff: ${r.handedOff ? "yes" : "no"}`, "");
  for (const t of r.transcript) md.push(`> 👤 ${t.customer}`, ...t.bot.map((b) => `>\n> 🤖 ${b.replace(/\n/g, "\n> ")}`), "");
}
writeFileSync(outFile, md.join("\n"));
console.log(`Passed ${ok}/${results.length}. Report: ${outFile}`);
