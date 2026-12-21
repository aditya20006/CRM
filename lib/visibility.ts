import { createHash } from "node:crypto";
import { q, q1 } from "./db";

/**
 * Who may see what. Every path that feeds the model or shows a source goes
 * through this module: nothing else decides visibility.
 *
 * - Email: the viewer has a mailbox copy of that message (email_mailboxes) AND
 *   it is linked to the contact. Checked per message, never per thread.
 * - Meeting and transcript: the viewer is an internal attendee.
 * - Note (insight): see canViewInsight.
 *
 * TEAM is the shared team profile (the stretch goal): it is built from every source linked to
 * the contact, so it never reaches a person directly. People read it through queries.teamState,
 * where any source they can't open is reduced to metadata (kind, date, owner): never its text.
 */

/** Pseudo-viewer of the shared team profile. Not a user id, so no session can ever be it. */
export const TEAM = "team";

export interface InsightLike {
  user_id?: string | null;
  userId?: string | null;
}

/** The one policy for notes. Author-only today; change it here and nowhere else. */
export function canViewInsight(viewerId: string, insight: InsightLike): boolean {
  return (insight.user_id ?? insight.userId) === viewerId;
}

export interface VisibleContext {
  viewerId: string;
  contactId: string;
  /** Every visible email linked to the contact, automated ones included. */
  emailIds: string[];
  transcriptIds: string[];
  insightIds: string[];
  /** Changes whenever a visible source is added, edited or removed. */
  hash: string;
  empty: boolean;
}

const emailRows = (viewerId: string, contactId: string) =>
  viewerId === TEAM
    ? q<{ id: string }>(
        `SELECT e.id FROM emails e JOIN contact_email_links l ON l.email_id = e.id AND l.contact_id = $1 ORDER BY e.id`,
        [contactId],
      )
    : q<{ id: string }>(
    `SELECT e.id FROM emails e
       JOIN contact_email_links l ON l.email_id = e.id AND l.contact_id = $2
       JOIN email_mailboxes m ON m.email_id = e.id AND m.user_id = $1
     ORDER BY e.id`,
    [viewerId, contactId],
  );

const meetingRows = async (viewerId: string, contactId: string) => {
  const viewer = viewerId === TEAM ? { email: "" } : await q1<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [viewerId]);
  if (!viewer) return [];
  const rows = await q<{ transcript_id: string; attendees: { email: string; isInternal: boolean }[]; lines: number }>(
    `SELECT m.transcript_id, m.attendees,
       (SELECT count(*)::int FROM transcript_entries t WHERE t.transcript_id = m.transcript_id) AS lines
     FROM meetings m WHERE m.contact_ids @> $1::jsonb AND m.transcript_id IS NOT NULL ORDER BY m.transcript_id`,
    [JSON.stringify([contactId])],
  );
  const me = viewer.email.toLowerCase();
  if (viewerId === TEAM) return rows;
  return rows.filter((m) => (m.attendees ?? []).some((a) => a.isInternal && a.email.toLowerCase() === me));
};

const insightRows = async (viewerId: string, contactId: string) => {
  const rows = await q<{ id: string; user_id: string; updated_at: string | null; created_at: string | null }>(
    `SELECT id, user_id, updated_at, created_at FROM insights WHERE contact_id = $1 AND deleted_at IS NULL ORDER BY id`,
    [contactId],
  );
  return viewerId === TEAM ? rows : rows.filter((r) => canViewInsight(viewerId, r));
};

/** The only emails, transcripts and notes the model may see for this viewer and contact. */
export async function getVisibleContext(viewerId: string, contactId: string): Promise<VisibleContext> {
  const [emails, meetings, notes] = await Promise.all([
    emailRows(viewerId, contactId),
    meetingRows(viewerId, contactId),
    insightRows(viewerId, contactId),
  ]);
  const fingerprint = [
    ...emails.map((e) => `e:${e.id}`),
    ...meetings.map((m) => `t:${m.transcript_id}:${m.lines}`),
    ...notes.map((n) => `n:${n.id}:${new Date(n.updated_at ?? n.created_at ?? 0).toISOString()}`),
  ].join("|");
  return {
    viewerId,
    contactId,
    emailIds: emails.map((e) => e.id),
    transcriptIds: meetings.map((m) => m.transcript_id),
    insightIds: notes.map((n) => n.id),
    hash: createHash("sha256").update(fingerprint).digest("hex").slice(0, 32),
    empty: !emails.length && !meetings.length && !notes.length,
  };
}

/** True when the viewer may open this source ref (email id, "transcript#line" or note id). */
export function refVisible(ctx: VisibleContext, ref: string) {
  if (ref.includes("#")) return ctx.transcriptIds.includes(ref.split("#")[0]);
  return ctx.emailIds.includes(ref) || ctx.insightIds.includes(ref);
}

/* ---------------- Fan-out: which teammates an incoming item reaches ---------------- */

export interface Target {
  contactId: string;
  viewerId: string;
}

export async function viewersOfEmail(emailId: string) {
  return (await q<{ user_id: string }>(`SELECT DISTINCT user_id FROM email_mailboxes WHERE email_id = $1`, [emailId])).map(
    (r) => r.user_id,
  );
}

export async function viewersOfMeeting(attendees: { email: string; isInternal: boolean }[]) {
  const users = await q<{ id: string; email: string }>(`SELECT id, email FROM users`);
  const internal = new Set(attendees.filter((a) => a.isInternal).map((a) => a.email.toLowerCase()));
  return users.filter((u) => internal.has(u.email.toLowerCase())).map((u) => u.id);
}

export async function viewersOfInsight(insight: InsightLike) {
  const users = await q<{ id: string }>(`SELECT id FROM users`);
  return users.filter((u) => canViewInsight(u.id, insight)).map((u) => u.id);
}

/** May this viewer open this source at all (any contact)? Used by the source viewer. */
export async function canOpenSource(viewerId: string, ref: string): Promise<boolean> {
  const t = /^(.+)#\d+$/.exec(ref);
  if (t) {
    const m = await q1<{ attendees: { email: string; isInternal: boolean }[] }>(
      `SELECT attendees FROM meetings WHERE transcript_id = $1`,
      [t[1]],
    );
    return Boolean(m && (await viewersOfMeeting(m.attendees ?? [])).includes(viewerId));
  }
  const mb = await q1(`SELECT 1 FROM email_mailboxes WHERE email_id = $1 AND user_id = $2`, [ref, viewerId]);
  if (mb) return true;
  const note = await q1<{ user_id: string }>(`SELECT user_id FROM insights WHERE id = $1 AND deleted_at IS NULL`, [ref]);
  return Boolean(note && canViewInsight(viewerId, note));
}

/* ---------------- Audiences: who can see each source (for shared caches) ---------------- */

/** Source id as cached facts use it: email id, transcript id (not line) or note id. */
export const sourceOfRef = (ref: string) => ref.split("#")[0];

/**
 * For every source linked to the contact, the exact set of teammates who can see it, computed
 * with getVisibleContext and nothing else. Nothing is stored: a mailbox, attendee or note change
 * shows up on the next call. A shared cache entry (a cohort digest) may only be read by a
 * teammate in its audience, and only covers sources whose audience is exactly that set.
 */
export async function sourceAudiences(contactId: string): Promise<Map<string, string[]>> {
  const users = await q<{ id: string }>(`SELECT id FROM users ORDER BY id`);
  const out = new Map<string, string[]>();
  for (const u of users) {
    const v = await getVisibleContext(u.id, contactId);
    for (const id of [...v.emailIds, ...v.transcriptIds, ...v.insightIds]) {
      if (!out.has(id)) out.set(id, []);
      out.get(id)!.push(u.id);
    }
  }
  return out;
}

export const audienceKey = (viewers: string[]) => [...viewers].sort().join(",");
