import { q, q1, type Row } from "./db";
import { NOISE_LABEL } from "./clean";
import type { SourceDetail } from "./types";
import { canOpenSource, getVisibleContext, type VisibleContext, refVisible, TEAM } from "./visibility";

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
  /** The visibility gate this pack was built from. */
  visible: VisibleContext;
  text: string;
  refs: Set<string>;
  counts: { emails: number; skippedEmails: number; transcriptLines: number; notes: number };
}

/**
 * Renders the evidence ONE teammate may see as citation-tagged text for the model.
 * Filtering happens here, before any prompt exists: getVisibleContext is the gate,
 * and an optional filter can only narrow it further (incremental updates).
 */
export async function buildEvidence(contact: Contact, viewerId: string, filter?: EvidenceFilter): Promise<EvidencePack> {
  const visible = await getVisibleContext(viewerId, contact.id);
  const narrow = (all: string[], only?: string[]) => (filter ? all.filter((id) => (only ?? []).includes(id)) : all);
  const pack = await renderEvidence(
    contact,
    {
      emailIds: narrow(visible.emailIds, filter?.emailIds),
      transcriptIds: narrow(visible.transcriptIds, filter?.transcriptIds),
      insightIds: narrow(visible.insightIds, filter?.insightIds),
    },
    // Claim ids are per profile: a correction's target means nothing in the shared team profile.
    { showEdits: Boolean(filter), showTargets: viewerId !== TEAM },
  );
  return { visible, ...pack };
}

/**
 * Renders exactly the sources it is given, with no visibility check of its own. Callers pass
 * ids that already went through the gate (buildEvidence), or ONE source for fact extraction.
 */
export async function renderEvidence(
  contact: Contact,
  ids: { emailIds: string[]; transcriptIds: string[]; insightIds: string[] },
  opts: { showEdits?: boolean; showTargets?: boolean } = {},
): Promise<Omit<EvidencePack, "visible">> {
  const { emailIds, transcriptIds, insightIds } = ids;
  const filter = opts.showEdits;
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
  if (emailIds.length) {
    const emails = await q(
      `SELECT e.* FROM emails e JOIN contact_email_links l ON l.email_id = e.id
       WHERE l.contact_id = $1 AND e.id = ANY($2)
       ORDER BY e.sent_at ASC`,
      [contact.id, emailIds],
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
  if (transcriptIds.length) {
    const meetings = await q(
      `SELECT * FROM meetings WHERE contact_ids @> $1::jsonb AND transcript_id = ANY($2)
       ORDER BY start_at ASC`,
      [JSON.stringify([contact.id]), transcriptIds],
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
  if (insightIds.length) {
    const notes = await q(
      `SELECT * FROM insights WHERE contact_id = $1 AND deleted_at IS NULL AND id = ANY($2)
       ORDER BY created_at ASC`,
      [contact.id, insightIds],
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
      const target = opts.showTargets && n.target_claim_id ? ` about profile claim [${n.target_claim_id}]` : "";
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

/** Refs this viewer may cite for this contact (validates model output after generation). */
export async function validRefs(contactId: string, viewerId: string): Promise<Set<string>> {
  const visible = await getVisibleContext(viewerId, contactId);
  const [emails, lines] = await Promise.all([
    visible.emailIds.length
      ? q<{ id: string }>(`SELECT id FROM emails WHERE id = ANY($1) AND noise IS NULL`, [visible.emailIds])
      : Promise.resolve([]),
    visible.transcriptIds.length
      ? q<{ ref: string }>(
          `SELECT transcript_id || '#' || ordinal AS ref FROM transcript_entries WHERE transcript_id = ANY($1)`,
          [visible.transcriptIds],
        )
      : Promise.resolve([]),
  ]);
  return new Set([...emails.map((r) => r.id), ...lines.map((r) => r.ref), ...visible.insightIds]);
}

/* ------------------------------------------------------------------ */
/* Source viewer: a source the viewer can't open does not exist for    */
/* them (no "private" placeholder, no owner names, no title).          */
/* ------------------------------------------------------------------ */

export async function getSourceDetail(ref: string, viewerId: string): Promise<SourceDetail | null> {
  if (!(await canOpenSource(viewerId, ref))) return null;
  const users = await getUsers();

  const transcriptMatch = /^(.+)#(\d+)$/.exec(ref);
  if (transcriptMatch) {
    const [, transcriptId, ordStr] = transcriptMatch;
    const ordinal = Number(ordStr);
    const m = await q1(`SELECT * FROM meetings WHERE transcript_id = $1`, [transcriptId]);
    if (!m) return null;
    const attendees: Attendee[] = m.attendees || [];
    const rows = await q(
      `SELECT * FROM transcript_entries WHERE transcript_id = $1 AND ordinal BETWEEN $2 AND $3 ORDER BY ordinal`,
      [transcriptId, ordinal - 2, ordinal + 2],
    );
    const contactRow = await q1<Contact>(`SELECT c.* FROM contacts c WHERE $1::jsonb @> to_jsonb(c.id)`, [
      JSON.stringify(m.contact_ids || []),
    ]);
    const focus = rows.find((r) => r.ordinal === ordinal);
    const tag = focus && contactRow ? speakerTag(focus.speaker_name, focus.speaker_user_id, contactRow, attendees, users) : null;
    return {
      ref,
      type: "transcript",
      owners: attendees.filter((a) => a.isInternal).map((a) => a.name),
      title: m.title,
      date: m.start_at,
      meta: [
        { label: "Attendees", value: attendees.map((a) => a.name).join(", ") },
        { label: "Line", value: String(ordinal) },
      ],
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
    const meta = [{ label: "From", value: `${email.from_name} <${email.from_email}>` }];
    if (email.to_emails) meta.push({ label: "To", value: email.to_emails });
    if (email.cc_emails) meta.push({ label: "Cc", value: email.cc_emails });
    if (email.noise) meta.push({ label: "Filtered", value: NOISE_LABEL[email.noise as keyof typeof NOISE_LABEL] });
    return {
      ref,
      type: "email",
      owners: [],
      title: email.subject,
      date: email.sent_at,
      meta,
      body: email.clean_text || email.body_text,
    };
  }

  const note = await q1(`SELECT * FROM insights WHERE id = $1 AND deleted_at IS NULL`, [ref]);
  if (note) {
    return {
      ref,
      type: "note",
      owners: [note.author_name],
      title: note.kind === "FEEDBACK" ? `Your correction` : `Your note`,
      date: note.updated_at || note.created_at,
      meta: [],
      edited: !!note.previous_text,
      body: note.text,
    };
  }
  return null;
}

/**
 * Team profile only: what a reader may know about a cited source they can't open. Kind, date and
 * whose it is, so they can ask that teammate. Never a subject, a sender's words, a body or a line.
 */
export async function restrictedSource(ref: string, contactId: string) {
  const team = await getVisibleContext(TEAM, contactId);
  if (!refVisible(team, ref)) return null;
  const users = await getUsers();
  const t = /^(.+)#(\d+)$/.exec(ref);
  if (t) {
    const m = await q1(`SELECT start_at, attendees FROM meetings WHERE transcript_id = $1`, [t[1]]);
    if (!m) return null;
    const owners = ((m.attendees || []) as Attendee[]).filter((a) => a.isInternal).map((a) => a.name);
    return { ref, type: "transcript" as const, date: m.start_at as string | null, owners, label: `Meeting attended by ${owners.join(", ")}` };
  }
  const e = await q1(`SELECT sent_at FROM emails WHERE id = $1`, [ref]);
  if (e) {
    const ids = (await q<{ user_id: string }>(`SELECT user_id FROM email_mailboxes WHERE email_id = $1`, [ref])).map((r) => r.user_id);
    const owners = users.filter((u) => ids.includes(u.id)).map((u) => u.name);
    return { ref, type: "email" as const, date: e.sent_at as string | null, owners, label: `Email in ${owners.join(" and ")}'s mailbox` };
  }
  const n = await q1(`SELECT author_name, kind, created_at, updated_at FROM insights WHERE id = $1 AND deleted_at IS NULL`, [ref]);
  if (n)
    return {
      ref,
      type: "note" as const,
      date: (n.updated_at || n.created_at) as string | null,
      owners: [n.author_name as string],
      label: `${n.kind === "FEEDBACK" ? "Correction" : "Note"} by ${n.author_name}`,
    };
  return null;
}

/** Short label + date for citation chips. Only refs the viewer can open are described. */
export async function describeRefs(refs: string[], visible: VisibleContext) {
  const out: Record<string, { type: "email" | "transcript" | "note"; date: string | null; label: string }> = {};
  const emailIds = refs.filter((r) => !r.includes("#") && visible.emailIds.includes(r));
  const noteIds = refs.filter((r) => !r.includes("#") && visible.insightIds.includes(r));
  const lineRefs = refs.filter((r) => r.includes("#") && visible.transcriptIds.includes(r.split("#")[0]));
  if (emailIds.length) {
    for (const e of await q(`SELECT id, sent_at, from_name FROM emails WHERE id = ANY($1)`, [emailIds]))
      out[e.id] = { type: "email", date: e.sent_at, label: `Email from ${e.from_name}` };
  }
  if (noteIds.length) {
    for (const n of await q(`SELECT id, created_at, updated_at, kind FROM insights WHERE id = ANY($1)`, [noteIds]))
      out[n.id] = { type: "note", date: n.updated_at || n.created_at, label: n.kind === "FEEDBACK" ? "Your correction" : "Your note" };
  }
  if (lineRefs.length) {
    const meetings = await q(`SELECT transcript_id, title, start_at FROM meetings WHERE transcript_id = ANY($1)`, [
      [...new Set(lineRefs.map((r) => r.split("#")[0]))],
    ]);
    for (const r of lineRefs) {
      const m = meetings.find((x) => x.transcript_id === r.split("#")[0]);
      if (m) out[r] = { type: "transcript", date: m.start_at, label: m.title };
    }
  }
  return out;
}
