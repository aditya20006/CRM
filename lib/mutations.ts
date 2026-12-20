import { randomUUID } from "node:crypto";
import { q, q1, rawQuery, ALL_TABLES, resetReadyFlag, ready } from "./db";
import { enqueueChange, type Pair } from "./agent";
import { canViewInsight, viewersOfEmail, viewersOfInsight, viewersOfMeeting } from "./visibility";
import { forgetSource } from "./facts";
import { insertEmails, insertLinks, insertMailboxes, insertMeetings } from "./seed";
import { SEED, type LiveEvent, type SeedEmail, type SeedMeeting, type SeedTranscript } from "./seed-data";

const shortId = () => randomUUID().slice(0, 8);

/* ------------------------------------------------------------------ */
/* Emails                                                              */
/* ------------------------------------------------------------------ */

/** Fans out only to teammates who have this email in their mailbox. */
export async function addEmail(email: SeedEmail, mailboxUserIds: string[], contactIds: string[]): Promise<Pair[]> {
  await insertEmails([email]);
  await insertMailboxes(mailboxUserIds.map((userId) => ({ emailId: email.id, userId })));
  await insertLinks(contactIds.map((contactId) => ({ contactId, emailId: email.id })));
  const viewers = await viewersOfEmail(email.id);
  const targets = contactIds.flatMap((contactId) => viewers.map((viewerId) => ({ contactId, viewerId })));
  await enqueueChange(targets, "email_added", email.id, `Email from ${email.fromName}: ${email.subject}`);
  return targets;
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
  return addEmail(email, [viewer.id], [contact.id]);
}

/* ------------------------------------------------------------------ */
/* Meetings                                                            */
/* ------------------------------------------------------------------ */

/** Fans out only to teammates who attended. */
export async function addTranscript(meeting: SeedMeeting, transcript: SeedTranscript): Promise<Pair[]> {
  await insertMeetings([meeting], [transcript]);
  const viewers = await viewersOfMeeting(meeting.attendees);
  const targets = meeting.contactIds.flatMap((contactId) => viewers.map((viewerId) => ({ contactId, viewerId })));
  await enqueueChange(targets, "transcript_added", transcript.id, `Meeting: ${meeting.title}`);
  return targets;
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
  return addTranscript(meeting, {
    id: transcriptId,
    meetingId,
    startTime: meeting.startAt,
    endTime: meeting.endAt,
    entries,
  });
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
  const targets = (await viewersOfInsight({ user_id: user.id })).map((viewerId) => ({ contactId: input.contactId, viewerId }));
  await enqueueChange(targets, "note_added", id, label);
  return { id, targets };
}

export async function updateNote(id: string, text: string, byUserId: string, at?: string) {
  const note = await q1(`SELECT * FROM insights WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!note) throw new Error("That note no longer exists.");
  if (!canViewInsight(byUserId, note)) throw new Error("You can only edit notes you can see.");
  if (note.text === text.trim()) return [] as Pair[];
  await q(`UPDATE insights SET previous_text = text, text = $2, updated_at = $3 WHERE id = $1`, [
    id,
    text.trim(),
    at ?? new Date().toISOString(),
  ]);
  // Its old facts must never be read again; the new text is extracted on the next build.
  await forgetSource(note.contact_id as string, id);
  const targets = (await viewersOfInsight(note)).map((viewerId) => ({ contactId: note.contact_id as string, viewerId }));
  await enqueueChange(targets, "note_updated", id, `${note.author_name} edited a note`);
  return targets;
}

export async function deleteNote(id: string, byUserId: string) {
  const note = await q1(`SELECT * FROM insights WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!note) throw new Error("That note no longer exists.");
  if (!canViewInsight(byUserId, note)) throw new Error("You can only delete notes you can see.");
  // Regenerate the profiles that could have used it: whoever may view it, plus
  // any profile that still cites it. Then purge the note itself.
  const viewers = new Set(await viewersOfInsight(note));
  const citing = await q<{ viewer_id: string }>(
    `SELECT viewer_id FROM viewer_profiles WHERE contact_id = $1 AND data::text LIKE $2`,
    [note.contact_id, `%"${id}"%`],
  );
  for (const c of citing) viewers.add(c.viewer_id);
  const targets = [...viewers].map((viewerId) => ({ contactId: note.contact_id as string, viewerId }));
  await enqueueChange(targets, "note_deleted", id, `${note.author_name} deleted a note`, { text: note.text });
  await q(`DELETE FROM insights WHERE id = $1`, [id]);
  // Its facts, and any digest built from them, go with it.
  await forgetSource(note.contact_id as string, id);
  return targets;
}

/* ------------------------------------------------------------------ */
/* Incoming CRM activity (the dataset's simulatedLiveEvents)           */
/* ------------------------------------------------------------------ */

export async function applyLiveEvent(event: LiveEvent): Promise<Pair[]> {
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
      return (await addNote({
        id: p.insight.id,
        contactId: p.insight.contactId,
        userId: p.insight.userId,
        kind: p.insight.kind,
        text: p.insight.text,
        createdAt: p.insight.createdAt,
      })).targets;
    case "INSIGHT_UPDATED":
      return updateNote(p.insightId, p.text, p.updatedByUserId, p.updatedAt);
    case "INSIGHT_DELETED":
      return deleteNote(p.insightId, p.deletedByUserId);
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
