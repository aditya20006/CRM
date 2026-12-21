import { enqueueChange, retryFailed } from "@/lib/agent";
import { fail, json, schedule, viewerOf } from "@/lib/api";
import { TEAM } from "@/lib/visibility";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { action, view } = (await req.json()) as { action: "rebuild" | "retry"; view?: "team" | "mine" };
    // The signed-in teammate's own profile, or the shared team profile when asked for.
    const reader = viewerOf(req);
    const pair = { contactId: id, viewerId: view === "team" ? TEAM : reader };
    if (action === "rebuild") {
      await retryFailed(pair);
      await enqueueChange([pair], "rebuild", null, "Full rebuild requested");
    } else if (action === "retry") {
      await retryFailed(pair);
    } else {
      return json({ error: "Unknown action" }, 400);
    }
    schedule([pair], 200);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
