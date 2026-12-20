import { fail, json, schedule, viewerOf } from "@/lib/api";
import { addManualEmail, addManualTranscript } from "@/lib/mutations";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Logs an email or a meeting transcript against a contact. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = (await req.json()) as {
      type: "email" | "meeting";
      direction?: "inbound" | "outbound";
      subject?: string;
      body?: string;
      title?: string;
      transcript?: string;
    };
    const viewerId = viewerOf(req);
    let targets: Awaited<ReturnType<typeof addManualEmail>> = [];
    if (body.type === "email") {
      if (!body.subject?.trim() || !body.body?.trim()) return json({ error: "Add a subject and a message." }, 400);
      targets = await addManualEmail({
        contactId: id,
        viewerId,
        direction: body.direction === "outbound" ? "outbound" : "inbound",
        subject: body.subject.trim(),
        body: body.body,
      });
    } else if (body.type === "meeting") {
      if (!body.title?.trim() || !body.transcript?.trim()) return json({ error: "Add a title and the transcript." }, 400);
      targets = await addManualTranscript({ contactId: id, viewerId, title: body.title.trim(), transcript: body.transcript });
    } else {
      return json({ error: "Unknown activity type" }, 400);
    }
    schedule(targets);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
