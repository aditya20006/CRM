import { fail, json, schedule, viewerOf } from "@/lib/api";
import { contactState, shouldProcess } from "@/lib/queries";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const pair = { contactId: id, viewerId: viewerOf(req) };
    if (await shouldProcess(pair)) schedule([pair], 300);
    const state = await contactState(id, pair.viewerId);
    if (!state) return json({ error: "Contact not found" }, 404);
    return json(state);
  } catch (err) {
    return fail(err, 500);
  }
}
