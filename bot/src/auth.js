// Signed, expiring tokens and cookie sessions. No credential ever travels in a URL for longer than a
// short login link, and every token is bound to ONE scope (a business id, or the operator "admin").
// Keys: SESSION_SECRET (recommended, dedicated) or, if it is not set, ADMIN_KEY. With neither, everything is denied.
// Each scope gets its own derived key, so a token for business A can never verify for business B.
import { timingSafeEqual } from "./wa.js";

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const LINK_TTL = 15 * 60;        // login link sent to the owner on WhatsApp: 15 minutes
export const SESSION_TTL = 8 * 60 * 60; // cookie session: 8 hours, then log in again

const master = (env) => env.SESSION_SECRET || env.ADMIN_KEY || "";

async function sign(env, scope, data) {
  const m = master(env);
  if (!m) return null; // fail closed
  const root = await crypto.subtle.importKey("raw", enc.encode(m), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await crypto.subtle.sign("HMAC", root, enc.encode("voithai:v1:" + scope));
  const key = await crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function issue(env, scope, ttlSec, now = Date.now()) {
  const body = b64u(enc.encode(JSON.stringify({ s: scope, e: Math.floor(now / 1000) + ttlSec })));
  const sig = await sign(env, scope, body);
  return sig ? `${body}.${sig}` : null;
}

// Returns true only for an untampered, unexpired token issued for exactly this scope.
export async function verify(env, scope, token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 400) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const want = await sign(env, scope, parts[0]);
  if (!want || !timingSafeEqual(parts[1], want)) return false;
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64u(parts[0])));
    return p.s === scope && p.e > now / 1000;
  } catch { return false; }
}

export const bizScope = (id, kind) => `biz-${kind}:${id}`; // kind: "link" | "session"
export const ADMIN_SCOPE = "admin-session";

// Short-lived login link for a business owner. Opening it sets a cookie and redirects to a clean URL.
export async function bizLoginUrl(env, origin, clientId) {
  const t = await issue(env, bizScope(clientId, "link"), LINK_TTL);
  return t ? `${origin}/b/${clientId}/login?t=${t}` : null;
}

export const bizUrl = (origin, clientId) => `${origin}/b/${clientId}`;

export const setCookie = (name, value, path, maxAge) => `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

export function readCookie(req, name) {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

// CSRF defence in depth (cookies are already SameSite=Strict): a POST must come from our own origin.
export function sameOrigin(req, url) {
  const origin = req.headers.get("origin");
  if (origin) return origin === url.origin;
  return req.headers.get("sec-fetch-site") === "same-origin";
}

export const clientIp = (req) => req.headers.get("cf-connecting-ip") || "unknown";

export function bearer(req) {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}
