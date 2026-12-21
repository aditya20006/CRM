/**
 * Signed session cookie: "<userId>.<expiresMs>.<hmac>". Web Crypto only, so the
 * same code verifies sessions in the proxy and in route handlers.
 */

export const SESSION_COOKIE = "session";
const MAX_AGE_S = 60 * 60 * 24 * 14;

const isProd = () => process.env.NODE_ENV === "production";

/**
 * In production both DEMO_PASSWORD and SESSION_SECRET must be set: without them nobody can
 * sign in and existing cookies are rejected, instead of the app quietly letting anyone in.
 * `npm run dev` keeps the password-free sign-in.
 */
export function authConfigError(): string | null {
  if (!isProd()) return null;
  const missing = ["DEMO_PASSWORD", "SESSION_SECRET"].filter((n) => !process.env[n]);
  return missing.length ? `Sign-in is disabled: set ${missing.join(" and ")} on the server.` : null;
}

function secret() {
  return process.env.SESSION_SECRET || `${process.env.DEMO_PASSWORD ?? ""}:${process.env.OPENROUTER_API_KEY ?? "local-dev"}`;
}

async function hmac(data: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createSession(userId: string) {
  const expires = Date.now() + MAX_AGE_S * 1000;
  const payload = `${userId}.${expires}`;
  return { value: `${payload}.${await hmac(payload)}`, maxAge: MAX_AGE_S };
}

export async function readSession(value: string | undefined | null): Promise<string | null> {
  if (!value || authConfigError()) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [userId, expires, sig] = parts;
  if (!/^user_[\w-]+$/.test(userId) || !(Number(expires) > Date.now())) return null;
  return safeEqual(sig, await hmac(`${userId}.${expires}`)) ? userId : null;
}

/** Login needs a password only when DEMO_PASSWORD is set (always set it when deployed). */
export const passwordRequired = () => isProd() || Boolean(process.env.DEMO_PASSWORD);
