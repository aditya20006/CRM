import { fail, json } from "@/lib/api";
import { resetWorkspace } from "@/lib/mutations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST() {
  try {
    await resetWorkspace();
    return json({ ok: true });
  } catch (err) {
    return fail(err, 500);
  }
}
