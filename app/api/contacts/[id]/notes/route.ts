import { fail, json, schedule, viewerOf } from "@/lib/api";
import { addNote } from "@/lib/mutations";
import { notesFor } from "@/lib/queries";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return json({ notes: await notesFor(id, viewerOf(req)) });
  } catch (err) {
    return fail(err, 500);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = (await req.json()) as { kind?: "NOTE" | "FEEDBACK"; text?: string; targetClaimId?: string };
    const text = (body.text || "").trim();
    if (text.length < 3) return json({ error: "Write a little more before saving." }, 400);
    if (text.length > 2000) return json({ error: "Keep notes under 2,000 characters." }, 400);
    const { id: noteId, targets } = await addNote({
      contactId: id,
      userId: viewerOf(req),
      kind: body.kind === "FEEDBACK" ? "FEEDBACK" : "NOTE",
      text,
      targetClaimId: body.targetClaimId ?? null,
    });
    schedule(targets);
    return json({ id: noteId });
  } catch (err) {
    return fail(err);
  }
}
