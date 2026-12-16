import { fail, json, schedule, viewerOf } from "@/lib/api";
import { contactState, shouldProcess } from "@/lib/queries";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (await shouldProcess(id)) schedule([id], 300);
    const state = await contactState(id, viewerOf(req));
    if (!state) return json({ error: "Contact not found" }, 404);
    return json(state);
  } catch (err) {
    return fail(err, 500);
  }
}
