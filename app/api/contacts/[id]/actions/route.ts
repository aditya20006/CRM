import { enqueueChange, retryFailed } from "@/lib/agent";
import { fail, json, schedule } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { action } = (await req.json()) as { action: "rebuild" | "retry" };
    if (action === "rebuild") {
      await retryFailed(id);
      await enqueueChange(id, "rebuild", null, "Full rebuild requested");
    } else if (action === "retry") {
      await retryFailed(id);
    } else {
      return json({ error: "Unknown action" }, 400);
    }
    schedule([id], 200);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
