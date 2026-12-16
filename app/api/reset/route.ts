import { fail, json, scheduleParallel } from "@/lib/api";
import { q } from "@/lib/db";
import { resetWorkspace } from "@/lib/mutations";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST() {
  try {
    await resetWorkspace();
    // Rebuild every profile right away, not only when someone opens it.
    scheduleParallel((await q(`SELECT id FROM contacts`)).map((r) => r.id as string));
    return json({ ok: true });
  } catch (err) {
    return fail(err, 500);
  }
}