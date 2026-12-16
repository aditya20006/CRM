import { fail, json, schedule } from "@/lib/api";
import { q } from "@/lib/db";
import { applyLiveEvent, liveEvents } from "@/lib/mutations";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SEED_EVENTS = liveEvents();

export async function GET() {
  try {
    const applied = await q<{ event_id: string; applied_at: string }>(`SELECT event_id, applied_at FROM applied_live_events`);
    const map = new Map(applied.map((a) => [a.event_id, a.applied_at]));
    const contacts = await q<{ id: string; name: string }>(`SELECT id, name FROM contacts`);
    const users = await q<{ id: string; name: string }>(`SELECT id, name FROM users`);
    const userName = (id: string) => users.find((u) => u.id === id)?.name ?? "A teammate";
    const notes = await q<{ id: string; text: string }>(`SELECT id, text FROM insights`);
    const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
    const describe = (e: (typeof SEED_EVENTS)[number]) => {
      const p = e.payload;
      switch (e.type) {
        case "EMAIL_ADDED":
          return { title: `Email from ${p.email.fromName}`, detail: `${p.email.subject} · ${clip(p.email.snippet, 110)}` };
        case "TRANSCRIPT_ADDED":
          return { title: `Meeting recorded: ${p.meeting.title}`, detail: `${p.transcript.entries.length} transcript lines` };
        case "INSIGHT_ADDED":
          return {
            title: `${p.insight.authorName} added a ${p.insight.kind === "FEEDBACK" ? "correction" : "note"}`,
            detail: clip(p.insight.text),
          };
        case "INSIGHT_UPDATED":
          return { title: `${userName(p.updatedByUserId)} edited a note`, detail: clip(p.text) };
        case "INSIGHT_DELETED": {
          const n = notes.find((x) => x.id === p.insightId);
          return { title: `${userName(p.deletedByUserId)} deleted a note`, detail: n ? clip(n.text) : "" };
        }
      }
      return { title: e.type, detail: "" };
    };
    return json({
      events: liveEvents().map((e) => ({
        id: e.eventId,
        type: e.type,
        occurredAt: e.occurredAt,
        ...describe(e),
        contactName:
          contacts.find(
            (c) =>
              c.id ===
              (e.payload.contactId ??
                e.payload.insight?.contactId ??
                e.payload.contactEmailLinks?.[0]?.contactId ??
                e.payload.meeting?.contactIds?.[0]),
          )?.name ?? null,
        appliedAt: map.get(e.eventId) ?? null,
      })),
    });
  } catch (err) {
    return fail(err, 500);
  }
}

/** Applies one queued event, or all remaining ones back to back. */
export async function POST(req: Request) {
  try {
    const { eventId, all } = (await req.json()) as { eventId?: string; all?: boolean };
    const events = liveEvents().filter((e) => (all ? true : e.eventId === eventId));
    if (!events.length) return json({ error: "Event not found" }, 404);
    const touched: string[] = [];
    for (const e of events) touched.push(...(await applyLiveEvent(e)));
    schedule(touched);
    return json({ ok: true, contacts: [...new Set(touched)] });
  } catch (err) {
    return fail(err);
  }
}
