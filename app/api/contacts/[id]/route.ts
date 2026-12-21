import { fail, json, schedule, viewerOf } from "@/lib/api";
import { contactState, shouldProcess } from "@/lib/queries";
import { TEAM } from "@/lib/visibility";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** The signed-in teammate's own profile, or with ?view=team the shared team profile as they may read it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const reader = viewerOf(req);
    const team = new URL(req.url).searchParams.get("view") === "team";
    const pair = { contactId: id, viewerId: team ? TEAM : reader };
    if (await shouldProcess(pair)) schedule([pair], 300);
    const state = await contactState(id, pair.viewerId, reader);
    if (!state) return json({ error: "Contact not found" }, 404);
    return json(state);
  } catch (err) {
    return fail(err, 500);
  }
}
