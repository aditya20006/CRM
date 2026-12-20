import { rawQuery } from "./db";
import { classifyEmailNoise, cleanEmailBody } from "./clean";
import { SEED, type SeedEmail, type SeedMeeting, type SeedTranscript } from "./seed-data";

/** Bulk insert via jsonb_to_recordset: one round trip per table. */
async function bulk(table: string, columns: Record<string, string>, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(columns);
  const defs = cols.map((c) => `${c} ${columns[c]}`).join(", ");
  await rawQuery(
    `INSERT INTO ${table} (${cols.join(", ")})
     SELECT ${cols.join(", ")} FROM jsonb_to_recordset($1::jsonb) AS x(${defs})
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(rows)],
  );
}

export function emailRow(e: SeedEmail) {
  return {
    id: e.id,
    thread_id: e.threadId,
    rfc_message_id: e.rfcMessageId,
    from_email: e.fromEmail,
    from_name: e.fromName,
    to_emails: e.toEmails,
    cc_emails: e.ccEmails,
    subject: e.subject,
    sent_at: e.sentAt,
    body_text: e.bodyText,
    clean_text: cleanEmailBody(e.bodyText),
    noise: classifyEmailNoise(e),
    is_inbound: e.isInbound,
    attachments: e.attachments ?? [],
  };
}

export const EMAIL_COLUMNS = {
  id: "text",
  thread_id: "text",
  rfc_message_id: "text",
  from_email: "text",
  from_name: "text",
  to_emails: "text",
  cc_emails: "text",
  subject: "text",
  sent_at: "timestamptz",
  body_text: "text",
  clean_text: "text",
  noise: "text",
  is_inbound: "boolean",
  attachments: "jsonb",
};

export async function insertEmails(emails: SeedEmail[]) {
  await bulk("emails", EMAIL_COLUMNS, emails.map(emailRow));
}

export async function insertMailboxes(rows: { emailId: string; userId: string }[]) {
  await bulk(
    "email_mailboxes",
    { email_id: "text", user_id: "text" },
    rows.map((r) => ({ email_id: r.emailId, user_id: r.userId })),
  );
}

export async function insertLinks(rows: { contactId: string; emailId: string }[]) {
  await bulk(
    "contact_email_links",
    { contact_id: "text", email_id: "text" },
    rows.map((r) => ({ contact_id: r.contactId, email_id: r.emailId })),
  );
}

export async function insertMeetings(meetings: SeedMeeting[], transcripts: SeedTranscript[]) {
  const transcriptByMeeting = new Map(transcripts.map((t) => [t.meetingId, t.id]));
  await bulk(
    "meetings",
    {
      id: "text",
      transcript_id: "text",
      title: "text",
      start_at: "timestamptz",
      end_at: "timestamptz",
      timezone: "text",
      organizer_name: "text",
      attendees: "jsonb",
      contact_ids: "jsonb",
    },
    meetings.map((m) => ({
      id: m.id,
      transcript_id: transcriptByMeeting.get(m.id) ?? null,
      title: m.title,
      start_at: m.startAt,
      end_at: m.endAt,
      timezone: m.timezone,
      organizer_name: m.organizerName,
      attendees: m.attendees,
      contact_ids: m.contactIds,
    })),
  );
  await bulk(
    "transcript_entries",
    {
      transcript_id: "text",
      meeting_id: "text",
      ordinal: "int",
      speaker_name: "text",
      speaker_user_id: "text",
      text: "text",
      start_time: "timestamptz",
    },
    transcripts.flatMap((t) =>
      t.entries.map((e) => ({
        transcript_id: t.id,
        meeting_id: t.meetingId,
        ordinal: e.ordinal,
        speaker_name: e.speakerName,
        speaker_user_id: e.speakerUserId,
        text: e.text,
        start_time: e.startTime,
      })),
    ),
  );
}

export async function seedDatabase() {
  await bulk("users", { id: "text", name: "text", email: "text", role: "text" }, SEED.users);
  await bulk(
    "contacts",
    { id: "text", name: "text", email: "text", company: "text", title: "text", phone: "text", sort: "int" },
    SEED.contacts.map((c, i) => ({ ...c, sort: i })),
  );
  await insertEmails(SEED.emails);
  await insertMailboxes(SEED.emailMailboxes);
  await insertLinks(SEED.contactEmailLinks);
  await insertMeetings(SEED.meetings, SEED.meetingTranscripts);
  await bulk(
    "insights",
    {
      id: "text",
      contact_id: "text",
      user_id: "text",
      author_name: "text",
      kind: "text",
      text: "text",
      created_at: "timestamptz",
      updated_at: "timestamptz",
    },
    SEED.contactInsights.map((i) => ({
      id: i.id,
      contact_id: i.contactId,
      user_id: i.userId,
      author_name: i.authorName,
      kind: i.kind,
      text: i.text,
      created_at: i.createdAt,
      updated_at: i.createdAt,
    })),
  );
  // One profile per (teammate, contact): nine in the demo.
  await bulk(
    "viewer_profiles",
    { contact_id: "text", viewer_id: "text", version: "int" },
    SEED.contacts.flatMap((c) => SEED.users.map((u) => ({ contact_id: c.id, viewer_id: u.id, version: 0 }))),
  );
  await rawQuery(`INSERT INTO app_meta (key, value) VALUES ('seeded', now()::text) ON CONFLICT (key) DO NOTHING`);
}
