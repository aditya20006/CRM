import { randomUUID } from "node:crypto";
import { q, q1, rawQuery, ALL_TABLES, resetReadyFlag, ready } from "./db";
import { enqueueChange } from "./agent";
import { insertEmails, insertLinks, insertMailboxes, insertMeetings } from "./seed";
import { SEED, type LiveEvent, type SeedEmail, type SeedMeeting, type SeedTranscript } from "./seed-data";

const shortId = () => randomUUID().slice(0, 8);

/* ------------------------------------------------------------------ */
/* Emails                                                              */
/* ------------------------------------------------------------------ */

export async function addEmail(email: SeedEmail, mailboxUserIds: string[], contactIds: string[]) {
  await insertEmails([email]);
  await insertMailboxes(mailboxUserIds.map((userId) => ({ emailId: email.id, userId })));
  await insertLinks(contactIds.map((contactId) => ({ contactId, emailId: email.id })));
  for (const contactId of contactIds) {
    await enqueueChange(contactId, "email_added", email.id, `Email from ${email.fromName}: ${email.subject}`);
  }
  return contactIds;
}

export async function addManualEmail(input: {
  contactId: string;
  viewerId: string;
  direction: "inbound" | "outbound";
  subject: string;
  body: string;
}) {
  const contact = await q1(`SELECT * FROM contacts WHERE id = $1`, [input.contactId]);
  const viewer = await q1(`SELECT * FROM users WHERE id = $1`, [input.viewerId]);
  if (!contact || !viewer) throw new Error("Unknown contact or teammate.");
  const inbound = input.direction === "inbound";
  const id = `email_m_${shortId()}`;
  const email: SeedEmail = {
    id,
    threadId: `thread_m_${shortId()}`,
    rfcMessageId: `<${id}@crm.local>`,
    mailboxUserId: viewer.id,
    fromEmail: inbound ? contact.email : viewer.email,
    fromName: inbound ? contact.name : viewer.name,
    toEmails: inbound ? viewer.email : contact.email,
    ccEmails: null,
    subject: input.subject,
    sentAt: new Date().toISOString(),
    snippet: input.body.slice(0, 140),
    bodyText: input.body,
    isInbound: inbound,
    attachments: [],
  };
  await addEmail(email, [viewer.id], [contact.id]);
  return id;
}

/* ------------------------------------------------------------------ */
/* Meetings                                                            */
/* ------------------------------------------------------------------ */

export async function addTranscript(meeting: SeedMeeting, transcript: SeedTranscript) {
  await insertMeetings([meeting], [transcript]);
  for (const contactId of meeting.contactIds) {
    await enqueueChange(contactId, "transcript_added", transcript.id, `Meeting: ${meeting.title}`);
  }
  return meeting.contactIds;
}

/** Accepts "Speaker: text" lines, as pasted from a recorder export. */
export async function addManualTranscript(input: { contactId: string; viewerId: string; title: string; transcript: string }) {
  const contact = await q1(`SELECT * FROM contacts WHERE id = $1`, [input.contactId]);
  const viewer = await q1(`SELECT * FROM users WHERE id = $1`, [input.viewerId]);
  if (!contact || !viewer) throw new Error("Unknown contact or teammate.");
  const users = await q(`SELECT * FROM users`);
  const lines = input.transcript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const now = Date.now();
  const entries = lines.map((line, i) => {
    const m = /^([^:]{1,60}):\s*(.+)$/.exec(line);
    const speakerName = m ? m[1].trim() : "Unknown speaker";
    const text = m ? m[2].trim() : line;
    const user = users.find((u) => u.name.toLowerCase() === speakerName.toLowerCase());
    const t = new Date(now + i * 10_000).toISOString();
    return {
      id: `entry_m_${shortId()}`,
      ordinal: i + 1,
      participantId: `p_${i}`,
      speakerName,
      speakerUserId: user?.id ?? null,
      text,
      startTime: t,
      endTime: t,
    };
  });
  if (!entries.length) throw new Error("The transcript is empty.");
  const meetingId = `meeting_m_${shortId()}`;
  const transcriptId = `transcript_m_${shortId()}`;
  const meeting: SeedMeeting = {
    id: meetingId,
    title: input.title,
    startAt: new Date(now).toISOString(),
    endAt: new Date(now + entries.length * 10_000).toISOString(),
    timezone: "UTC",
    organizerEmail: viewer.email,
    organizerName: viewer.name,
    attendees: [
      { name: viewer.name, email: viewer.email, isInternal: true },
      { name: contact.name, email: contact.email, isInternal: false },
    ],
    contactIds: [contact.id],
  };
  await addTranscript(meeting, {
    id: transcriptId,
    meetingId,
    startTime: meeting.startAt,
    endTime: meeting.endAt,
    entries,
  });
  return transcriptId;
}

/* ------------------------------------------------------------------ */
/* Notes and corrections                                               */
/* ------------------------------------------------------------------ */

export async function addNote(input: {
  id?: string;
  contactId: string;
  userId: string;
  kind: "NOTE" | "FEEDBACK";
  text: string;
  targetClaimId?: string | null;
  createdAt?: string;
}) {
  const user = await q1(`SELECT * FROM users WHERE id = $1`, [input.userId]);
  if (!user) throw new Error("Unknown teammate.");
  const id = input.id ?? `insight_m_${shortId()}`;
  const at = input.createdAt ?? new Date().toISOString();
  await q(
    `INSERT INTO insights (id, contact_id, user_id, author_name, kind, text, target_claim_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     ON CONFLICT (id) DO UPDATE SET text = EXCLUDED.text, kind = EXCLUDED.kind, deleted_at = NULL, updated_at = EXCLUDED.updated_at`,
    [id, input.contactId, user.id, user.name, input.kind, input.text.trim(), input.targetClaimId ?? null, at],
  );
  const label =
    input.kind === "FEEDBACK"
      ? `${user.name} corrected the profile${input.targetClaimId ? "" : ""}`
      : `${user.name} added a note`;
  await enqueueChange(input.contactId, "note_added", id, label);
  return id;
}

export async function updateNote(id: string, text: string, byUserId: string, at?: string) {
  const note = await q1(`SELECT * FROM insights WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!note) throw new Error("That note no longer exists.");
  if (note.user_id !== byUserId) throw new Error("Only the author can edit this note.");
  if (note.text === text.trim()) return note.contact_id as string;
  await q(`UPDATE insights SET previous_text = text, text = $2, updated_at = $3 WHERE id = $1`, [
    id,
    text.trim(),
    at ?? new Date().toISOString(),
  ]);
  await enqueueChange(note.contact_id, "note_updated", id, `${note.author_name} edited a note`);
  return note.contact_id as string;
}

export async function deleteNote(id: string, byUserId: string) {
  const note = await q1(`SELECT * FROM insights WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!note) throw new Error("That note no longer exists.");
  if (note.user_id !== byUserId) throw new Error("Only the author can delete this note.");
  await q(`UPDATE insights SET deleted_at = now() WHERE id = $1`, [id]);
  await enqueueChange(note.contact_id, "note_deleted", id, `${note.author_name} deleted a note`);
  return note.contact_id as string;
}

/* ------------------------------------------------------------------ */
/* Incoming CRM activity (the dataset's simulatedLiveEvents)           */
/* ------------------------------------------------------------------ */

export async function applyLiveEvent(event: LiveEvent): Promise<string[]> {
  const claimed = await q1(
    `INSERT INTO applied_live_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING event_id`,
    [event.eventId],
  );
  if (!claimed) return [];
  const p = event.payload;
  switch (event.type) {
    case "EMAIL_ADDED":
      return addEmail(
        p.email,
        p.emailMailboxes.map((m: { userId: string }) => m.userId),
        p.contactEmailLinks.map((l: { contactId: string }) => l.contactId),
      );
    case "TRANSCRIPT_ADDED":
      return addTranscript(p.meeting, p.transcript);
    case "INSIGHT_ADDED":
      await addNote({
        id: p.insight.id,
        contactId: p.insight.contactId,
        userId: p.insight.userId,
        kind: p.insight.kind,
        text: p.insight.text,
        createdAt: p.insight.createdAt,
      });
      return [p.insight.contactId];
    case "INSIGHT_UPDATED":
      return [await updateNote(p.insightId, p.text, p.updatedByUserId, p.updatedAt)];
    case "INSIGHT_DELETED":
      return [await deleteNote(p.insightId, p.deletedByUserId)];
  }
  return [];
}

export function liveEvents() {
  return SEED.simulatedLiveEvents;
}

/* ------------------------------------------------------------------ */
/* Reset                                                               */
/* ------------------------------------------------------------------ */

export async function resetWorkspace() {
  await ready();
  await rawQuery(`TRUNCATE ${ALL_TABLES.join(", ")} RESTART IDENTITY`);
  resetReadyFlag();
  await ready();
}
