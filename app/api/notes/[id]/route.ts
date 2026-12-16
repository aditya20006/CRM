import { fail, json, schedule, viewerOf } from "@/lib/api";
import { deleteNote, updateNote } from "@/lib/mutations";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { text } = (await req.json()) as { text?: string };
    if (!text || text.trim().length < 3) return json({ error: "Write a little more before saving." }, 400);
    const contactId = await updateNote(id, text, viewerOf(req));
    schedule([contactId]);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const contactId = await deleteNote(id, viewerOf(req));
    schedule([contactId]);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
