import { enqueueChange, retryFailed } from "@/lib/agent";
import { fail, json, schedule, viewerOf } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { action } = (await req.json()) as { action: "rebuild" | "retry" };
    // Only the signed-in teammate's own profile is rebuilt.
    const pair = { contactId: id, viewerId: viewerOf(req) };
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
