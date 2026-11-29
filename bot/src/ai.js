// LLM call. Default: Cloudflare Workers AI (free tier, data not used for training).
// Optional: Anthropic (set AI_PROVIDER="anthropic" and the ANTHROPIC_API_KEY secret).
import Anthropic from "@anthropic-ai/sdk";

export async function complete(env, system, messages) {
  const text = env.AI_PROVIDER === "anthropic" ? await anthropic(env, system, messages) : await workersAI(env, system, messages);
  return parseJSON(text);
}

async function workersAI(env, system, messages) {
  const r = await env.AI.run(env.AI_MODEL, {
    messages: [{ role: "system", content: system }, ...messages],
    max_tokens: 600,
    temperature: 0.3,
  });
  return typeof r.response === "string" ? r.response : JSON.stringify(r.response);
}

async function anthropic(env, system, messages) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const r = await client.beta.messages.create({
    model: env.ANTHROPIC_MODEL || "claude-opus-5-5",
    max_tokens: 2000,
    system,
    messages,
    output_config: { effort: "low" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  if (r.stop_reason === "refusal") return JSON.stringify({ reply: "", action: "handoff" });
  return r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

// Models sometimes wrap JSON in prose or ``` fences: take the outermost {...}.
export function parseJSON(text) {
  const s = String(text || "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch {}
  }
  return { reply: s.replace(/```(json)?/g, "").trim(), action: "none" };
}
