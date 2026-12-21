import { cookies } from "next/headers";
import { q, q1 } from "@/lib/db";
import { fail, json } from "@/lib/api";
import { authConfigError, createSession, passwordRequired, readSession, safeEqual, SESSION_COOKIE } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Who can sign in, and who is signed in now. */
export async function GET() {
  try {
    const store = await cookies();
    const me = await readSession(store.get(SESSION_COOKIE)?.value);
    const users = await q(`SELECT id, name, role FROM users ORDER BY name`);
    return json({ users, me, passwordRequired: passwordRequired() });
  } catch (err) {
    return fail(err, 500);
  }
}

/** Sign in as a teammate. */
export async function POST(req: Request) {
  try {
    const misconfigured = authConfigError();
    if (misconfigured) return json({ error: misconfigured }, 503);
    const body = (await req.json().catch(() => ({}))) as { userId?: string; password?: string };
    const user = body.userId ? await q1(`SELECT id FROM users WHERE id = $1`, [body.userId]) : null;
    if (!user) return json({ error: "Choose who you are." }, 400);
    const expected = process.env.DEMO_PASSWORD;
    if (expected && !safeEqual(String(body.password ?? ""), expected)) {
      await new Promise((r) => setTimeout(r, 400));
      return json({ error: "That password isn't right." }, 401);
    }
    const session = await createSession(user.id);
    const store = await cookies();
    store.set(SESSION_COOKIE, session.value, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: session.maxAge,
    });
    return json({ ok: true });
  } catch (err) {
    return fail(err, 500);
  }
}

/** Sign out. */
export async function DELETE() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  return json({ ok: true });
}
