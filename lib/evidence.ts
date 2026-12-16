import { q, q1, type Row } from "./db";
import { NOISE_LABEL } from "./clean";
import type { SourceDetail } from "./types";

export interface Contact {
  id: string;
  name: string;
  email: string;
  company: string;
  title: string;
  phone: string;
}

interface Attendee {
  name: string;
  email: string;
  isInternal: boolean;
}

export async function getContact(id: string) {
  return q1<Contact>(`SELECT id, name, email, company, title, phone FROM contacts WHERE id = $1`, [id]);
}

async function getUsers() {
  return q<{ id: string; name: string; email: string; role: string }>(`SELECT * FROM users`);
}

const domainOf = (email: string) => (email.split("@")[1] || "").toLowerCase();
const day = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : "unknown date");

function partyLabeler(contact: Contact, users: { name: string; email: string }[], known: Map<string, string>) {
  const internal = new Map(users.map((u) => [u.email.toLowerCase(), u.name]));
  const contactDomain = domainOf(contact.email);
  return (email: string, name?: string) => {
    const e = email.trim().toLowerCase();
    if (e === contact.email.toLowerCase()) return `${contact.name} (THE CONTACT)`;
    if (internal.has(e)) return `${internal.get(e)} (our teammate)`;
    const display = name || known.get(e) || e.split("@")[0];
    if (domainOf(e) === contactDomain) return `${display} (${contact.company} colleague)`;
    return display;
  };
}

/**
 * Teammates who may read an email: everyone on it (From, To, Cc) plus whoever's
 * mailbox it was synced from. A copy synced from one mailbox is still readable by
 * a colleague who was copied on the same message.
 */
function emailReaders(
  email: { from_email: string; to_emails: string | null; cc_emails: string | null },
  mailboxOwners: string[],
  users: { id: string; email: string }[],
) {
  const onIt = new Set(
    [email.from_email, ...splitList(email.to_emails), ...splitList(email.cc_emails)].map((e) => e.trim().toLowerCase()),
  );
  return users.filter((u) => mailboxOwners.includes(u.id) || onIt.has(u.email.toLowerCase())).map((u) => u.id);
}

function splitList(v: string | null) {
  return (v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function speakerTag(
  label: string,
  speakerUserId: string | null,
  contact: Contact,
  attendees: Attendee[],
  users: { id: string; name: string }[],
) {
  if (speakerUserId) {
    const u = users.find((x) => x.id === speakerUserId);
    return { tag: `${u?.name ?? label} (our teammate, verified)`, kind: "teammate" as const };
  }
  const norm = label.replace(/\(.*?\)/g, "").trim().toLowerCase();
  const first = (n: string) => n.split(" ")[0].toLowerCase();
  if (norm && (norm === contact.name.toLowerCase() || norm === first(contact.name)))
    return { tag: `"${label}" [label matches THE CONTACT; unverified]`, kind: "contact" as const };
  const match = attendees.find((a) => norm && (norm === a.name.toLowerCase() || norm === first(a.name)));
  if (match)
    return {
      tag: `"${label}" [label matches ${match.name}${match.isInternal ? " (our teammate)" : ""}; unverified]`,
      kind: match.isInternal ? ("teammate" as const) : ("other" as const),
    };
  return { tag: `"${label}" [unidentified speaker; could be anyone in the room]`, kind: "unknown" as const };
}

export interface EvidenceFilter {
  emailIds?: string[];
  transcriptIds?: string[];
  insightIds?: string[];
}

export interface EvidencePack {
  text: string;
  refs: Set<string>;
  counts: { emails: number; skippedEmails: number; transcriptLines: number; notes: number };
}

/** Renders a contact's evidence as compact, citation-tagged text for the model. */
export async function buildEvidence(contact: Contact, filter?: EvidenceFilter): Promise<EvidencePack> {
  const users = await getUsers();
  const senders = await q<{ from_email: string; from_name: string }>(
    `SELECT DISTINCT ON (lower(from_email)) from_email, from_name FROM emails WHERE from_name NOT LIKE '%(%' ORDER BY lower(from_email)`,
  );
  const known = new Map(senders.map((s) => [s.from_email.toLowerCase(), s.from_name]));
  const label = partyLabeler(contact, users, known);
  const refs = new Set<string>();
  const parts: string[] = [];
  const counts = { emails: 0, skippedEmails: 0, transcriptLines: 0, notes: 0 };

  // ---- Emails
  if (!filter || filter.emailIds?.length) {
    const emails = await q(
      `SELECT e.* FROM emails e JOIN contact_email_links l ON l.email_id = e.id
       WHERE l.contact_id = $1 ${filter ? "AND e.id = ANY($2)" : ""}
       ORDER BY e.sent_at ASC`,
      filter ? [contact.id, filter.emailIds] : [contact.id],
    );
    const threads = new Map<string, Row[]>();
    for (const e of emails) {
      if (e.noise) {
        counts.skippedEmails++;
        continue;
      }
      if (!threads.has(e.thread_id)) threads.set(e.thread_id, []);
      threads.get(e.thread_id)!.push(e);
    }
    if (threads.size) parts.push("## EMAILS (quoted history, banners and legal footers already removed)");
    for (const msgs of threads.values()) {
      const subject = String(msgs[0].subject || "").replace(/^((re|fwd?|fw):\s*)+/i, "");
      parts.push(`### Thread: ${subject}`);
      for (const e of msgs) {
        refs.add(e.id);
        counts.emails++;
        const to = splitList(e.to_emails).map((x) => label(x));
        const cc = splitList(e.cc_emails).map((x) => label(x));
        const header = [
          `[${e.id}] ${day(e.sent_at)}`,
          `From: ${label(e.from_email, e.from_name)}`,
          to.length ? `To: ${to.join(", ")}` : "",
          cc.length ? `Cc: ${cc.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(" | ");
        parts.push(`${header}\n${e.clean_text || "(empty)"}`);
      }
    }
  }

  // ---- Transcripts
  if (!filter || filter.transcriptIds?.length) {
    const meetings = await q(
      `SELECT * FROM meetings WHERE contact_ids @> $1::jsonb ${filter ? "AND transcript_id = ANY($2)" : ""}
       ORDER BY start_at ASC`,
      filter ? [JSON.stringify([contact.id]), filter.transcriptIds] : [JSON.stringify([contact.id])],
    );
    for (const m of meetings) {
      if (!m.transcript_id) continue;
      const entries = await q(
        `SELECT * FROM transcript_entries WHERE transcript_id = $1 ORDER BY ordinal`,
        [m.transcript_id],
      );
      const attendees: Attendee[] = m.attendees || [];
      parts.push(
        `## MEETING [${m.transcript_id}] "${m.title}" on ${day(m.start_at)}\nInvitees: ${attendees
          .map((a) => label(a.email, a.name))
          .join(", ")}\nSpeaker labels come from the recorder and are NOT verified identities.`,
      );
      for (const en of entries) {
        const ref = `${m.transcript_id}#${en.ordinal}`;
        refs.add(ref);
        counts.transcriptLines++;
        const { tag } = speakerTag(en.speaker_name, en.speaker_user_id, contact, attendees, users);
        parts.push(`[${ref}] ${tag}: ${en.text}`);
      }
    }
  }

  // ---- Teammate notes
  if (!filter || filter.insightIds?.length) {
    const notes = await q(
      `SELECT * FROM insights WHERE contact_id = $1 AND deleted_at IS NULL ${filter ? "AND id = ANY($2)" : ""}
       ORDER BY created_at ASC`,
      filter ? [contact.id, filter.insightIds] : [contact.id],
    );
    if (notes.length) parts.push("## TEAMMATE NOTES AND CORRECTIONS (written by our own sales team)");
    for (const n of notes) {
      refs.add(n.id);
      counts.notes++;
      const kind = n.kind === "FEEDBACK" ? "CORRECTION" : "NOTE";
      const edited =
        n.previous_text && filter
          ? `\n  (This note was EDITED on ${day(n.updated_at)}. The previous text is no longer valid: "${n.previous_text}")`
          : "";
      const target = n.target_claim_id ? ` about profile claim [${n.target_claim_id}]` : "";
      parts.push(`[${n.id}] ${day(n.updated_at || n.created_at)} ${kind} by ${n.author_name}${target}: ${n.text}${edited}`);
    }
  }

  return { text: parts.join("\n\n"), refs, counts };
}

/**
 * Transcript refs whose speaker is NOT verifiably the contact (unidentified
 * labels, or labels matching someone else). Used to stop the model from
 * presenting those lines as the contact's own words.
 */
export async function unverifiedContactLines(contact: Contact): Promise<Set<string>> {
  const users = await getUsers();
  const rows = await q(
    `SELECT t.transcript_id, t.ordinal, t.speaker_name, t.speaker_user_id, m.attendees
     FROM transcript_entries t JOIN meetings m ON m.id = t.meeting_id WHERE m.contact_ids @> $1::jsonb`,
    [JSON.stringify([contact.id])],
  );
  const out = new Set<string>();
  for (const r of rows) {
    const { kind } = speakerTag(r.speaker_name, r.speaker_user_id, contact, r.attendees || [], users);
    if (kind !== "contact") out.add(`${r.transcript_id}#${r.ordinal}`);
  }
  return out;
}

/** All refs that currently exist for a contact (used to validate model citations). */
export async function validRefs(contactId: string): Promise<Set<string>> {
  const [emails, lines, notes] = await Promise.all([
    q<{ id: string }>(
      `SELECT e.id FROM emails e JOIN contact_email_links l ON l.email_id = e.id WHERE l.contact_id = $1 AND e.noise IS NULL`,
      [contactId],
    ),
    q<{ ref: string }>(
      `SELECT t.transcript_id || '#' || t.ordinal AS ref FROM transcript_entries t
       JOIN meetings m ON m.id = t.meeting_id WHERE m.contact_ids @> $1::jsonb`,
      [JSON.stringify([contactId])],
    ),
    q<{ id: string }>(`SELECT id FROM insights WHERE contact_id = $1 AND deleted_at IS NULL`, [contactId]),
  ]);
  return new Set([...emails.map((r) => r.id), ...lines.map((r) => r.ref), ...notes.map((r) => r.id)]);
}

/* ------------------------------------------------------------------ */
/* Source viewer with per-teammate access control                      */
/* ------------------------------------------------------------------ */

export async function getSourceDetail(ref: string, viewerId: string): Promise<SourceDetail | null> {
  const users = await getUsers();
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? id;

  const transcriptMatch = /^(.+)#(\d+)$/.exec(ref);
  if (transcriptMatch) {
    const [, transcriptId, ordStr] = transcriptMatch;
    const ordinal = Number(ordStr);
    const m = await q1(`SELECT * FROM meetings WHERE transcript_id = $1`, [transcriptId]);
    if (!m) return null;
    const attendees: Attendee[] = m.attendees || [];
    const internalOwners = users.filter((u) =>
      attendees.some((a) => a.isInternal && a.email.toLowerCase() === u.email.toLowerCase()),
    );
    const accessible = internalOwners.some((u) => u.id === viewerId);
    const base: SourceDetail = {
      ref,
      type: "transcript",
      accessible,
      owners: internalOwners.map((u) => u.name),
      title: m.title,
      date: m.start_at,
      meta: [
        { label: "Attendees", value: attendees.map((a) => a.name).join(", ") },
        { label: "Line", value: String(ordinal) },
      ],
    };
    if (!accessible) return base;
    const rows = await q(
      `SELECT * FROM transcript_entries WHERE transcript_id = $1 AND ordinal BETWEEN $2 AND $3 ORDER BY ordinal`,
      [transcriptId, ordinal - 2, ordinal + 2],
    );
    const contactRow = await q1<Contact>(
      `SELECT c.* FROM contacts c WHERE $1::jsonb @> to_jsonb(c.id)`,
      [JSON.stringify(m.contact_ids || [])],
    );
    const focus = rows.find((r) => r.ordinal === ordinal);
    const tag = focus && contactRow ? speakerTag(focus.speaker_name, focus.speaker_user_id, contactRow, attendees, users) : null;
    return {
      ...base,
      context: rows.map((r) => ({ ordinal: r.ordinal, speaker: r.speaker_name, text: r.text, focus: r.ordinal === ordinal })),
      speakerNote:
        tag?.kind === "teammate" && focus?.speaker_user_id
          ? "Speaker verified as a teammate."
          : tag?.kind === "unknown"
            ? `Speaker label "${focus?.speaker_name}" could not be matched to an invitee.`
            : `Speaker label "${focus?.speaker_name}" comes from the recorder and is not verified.`,
    };
  }

  const email = await q1(`SELECT * FROM emails WHERE id = $1`, [ref]);
  if (email) {
    const owners = await q<{ user_id: string }>(`SELECT user_id FROM email_mailboxes WHERE email_id = $1`, [ref]);
    const readers = emailReaders(email as never, owners.map((o) => o.user_id), users);
    const accessible = readers.includes(viewerId);
    const base: SourceDetail = {
      ref,
      type: "email",
      accessible,
      owners: readers.map(nameOf),
      title: email.subject,
      date: email.sent_at,
      meta: [{ label: "From", value: `${email.from_name} <${email.from_email}>` }],
    };
    if (!accessible) return base;
    if (email.to_emails) base.meta.push({ label: "To", value: email.to_emails });
    if (email.cc_emails) base.meta.push({ label: "Cc", value: email.cc_emails });
    if (email.noise) base.meta.push({ label: "Filtered", value: NOISE_LABEL[email.noise as keyof typeof NOISE_LABEL] });
    return { ...base, body: email.clean_text || email.body_text };
  }

  const note = await q1(`SELECT * FROM insights WHERE id = $1`, [ref]);
  if (note) {
    const accessible = note.user_id === viewerId;
    const base: SourceDetail = {
      ref,
      type: "note",
      accessible,
      owners: [note.author_name],
      title: note.kind === "FEEDBACK" ? `Correction by ${note.author_name}` : `Note by ${note.author_name}`,
      date: note.updated_at || note.created_at,
      meta: [],
      deleted: !!note.deleted_at,
      edited: !!note.previous_text,
    };
    if (!accessible) return base;
    return { ...base, body: note.text };
  }
  return null;
}

/** Short label + date for citation chips, without exposing content. */
export async function describeRefs(refs: string[], viewerId: string) {
  const out: Record<
    string,
    { type: "email" | "transcript" | "note"; date: string | null; label: string; accessible: boolean }
  > = {};
  const emailIds = refs.filter((r) => !r.includes("#"));
  const transcriptIds = [...new Set(refs.filter((r) => r.includes("#")).map((r) => r.split("#")[0]))];
  if (emailIds.length) {
    const users = await getUsers();
    const emails = await q(
      `SELECT e.id, e.sent_at, e.from_name, e.from_email, e.to_emails, e.cc_emails,
         coalesce((SELECT json_agg(m.user_id) FROM email_mailboxes m WHERE m.email_id = e.id), '[]'::json) AS owners
       FROM emails e WHERE e.id = ANY($1)`,
      [emailIds],
    );
    for (const e of emails)
      out[e.id] = {
        type: "email",
        date: e.sent_at,
        label: `Email from ${e.from_name}`,
        accessible: emailReaders(e as never, e.owners as string[], users).includes(viewerId),
      };
    const notes = await q(`SELECT id, user_id, created_at, updated_at, author_name, kind FROM insights WHERE id = ANY($1)`, [
      emailIds,
    ]);
    for (const n of notes)
      out[n.id] = {
        type: "note",
        date: n.updated_at || n.created_at,
        label: `${n.kind === "FEEDBACK" ? "Correction" : "Note"} by ${n.author_name}`,
        accessible: n.user_id === viewerId,
      };
  }
  if (transcriptIds.length) {
    const viewer = (await getUsers()).find((u) => u.id === viewerId);
    const meetings = await q(`SELECT transcript_id, title, start_at, attendees FROM meetings WHERE transcript_id = ANY($1)`, [
      transcriptIds,
    ]);
    for (const r of refs.filter((r) => r.includes("#"))) {
      const m = meetings.find((x) => x.transcript_id === r.split("#")[0]);
      if (!m) continue;
      const attended = ((m.attendees || []) as Attendee[]).some(
        (a) => a.isInternal && viewer && a.email.toLowerCase() === viewer.email.toLowerCase(),
      );
      out[r] = { type: "transcript", date: m.start_at, label: m.title, accessible: attended };
    }
  }
  return out;
}
