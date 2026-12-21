import { q, q1 } from "./db";
import { describeRefs, restrictedSource } from "./evidence";
import { llmConfigured, modelName } from "./llm";
import { SECTION_KEYS, type CalEvent, type Profile } from "./types";
import { PRIVATE_REASON, awayTitle, cleanText } from "./text";
import { parseOutOfOffice } from "./ooo";
import { canViewInsight, getVisibleContext, TEAM, type VisibleContext } from "./visibility";
import type { Pair } from "./agent";

/**
 * Everything here reads ONE viewer's own profile: it only ever contains what was generated
 * from their own visible sources. The one exception is the shared team profile (viewer TEAM),
 * read by a person (the reader): its citations to sources the reader can't open are described
 * by metadata only (restrictedSource), never by their text.
 */

/** Chips for the team profile: normal for sources the reader can open, metadata only otherwise. */
async function teamRefs(refs: string[], reader: string, contactId: string) {
  const mine = await describeRefs(refs, await getVisibleContext(reader, contactId));
  const out: Record<string, { type: "email" | "transcript" | "note"; date: string | null; label: string; restricted?: boolean }> = { ...mine };
  for (const r of refs) {
    if (out[r]) continue;
    const meta = await restrictedSource(r, contactId);
    if (meta) out[r] = { type: meta.type, date: meta.date, label: meta.label, restricted: true };
  }
  return out;
}

/** Absences never reveal why (also for events saved before this rule existed). */
const neutralAway = (e: CalEvent): CalEvent =>
  e.kind === "away"
    ? { ...e, title: awayTitle(e.title), detail: e.detail && !PRIVATE_REASON.test(e.detail) ? e.detail : null }
    : e;

export async function listContacts(viewerId: string) {
  return q(
    `SELECT c.id, c.name, c.company, c.title, p.version, p.updated_at, p.last_error, (p.data IS NOT NULL) AS built,
       (p.lock_until IS NOT NULL AND p.lock_until > now()) AS locked,
       (SELECT count(*)::int FROM viewer_changes ch
         WHERE ch.contact_id = c.id AND ch.viewer_id = $1 AND ch.status IN ('pending','processing')) AS queued
     FROM contacts c LEFT JOIN viewer_profiles p ON p.contact_id = c.id AND p.viewer_id = $1 ORDER BY c.sort`,
    [viewerId],
  );
}

export async function contactState(contactId: string, viewerId: string, reader?: string) {
  const contact = await q1(`SELECT * FROM contacts WHERE id = $1`, [contactId]);
  if (!contact) return null;
  const p = await q1(
    `SELECT version, data, updated_at, last_error, last_error_at,
       (lock_until IS NOT NULL AND lock_until > now()) AS locked
     FROM viewer_profiles WHERE contact_id = $1 AND viewer_id = $2`,
    [contactId, viewerId],
  );
  const counts = await q1<{ pending: number; processing: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'processing')::int AS processing,
            count(*) FILTER (WHERE status = 'failed')::int AS failed
     FROM viewer_changes WHERE contact_id = $1 AND viewer_id = $2`,
    [contactId, viewerId],
  );
  const visible = await getVisibleContext(viewerId, contactId);
  const profile = (p?.data ?? null) as Profile | null;
  const refs = new Set<string>();
  if (profile) {
    profile.summary.text = cleanText(profile.summary.text);
    profile.summary.sources.forEach((r) => refs.add(r));
    for (const k of SECTION_KEYS)
      profile.sections[k].forEach((c) => {
        c.text = cleanText(c.text);
        c.sources.forEach((r) => refs.add(r));
      });
    profile.events = (profile.events ?? []).map(neutralAway);
    profile.events.forEach((e) => e.sources.forEach((r) => refs.add(r)));
  }
  const lastVersion = await q1(
    `SELECT summary, created_at, mode FROM viewer_profile_versions
     WHERE contact_id = $1 AND viewer_id = $2 AND data IS NOT NULL ORDER BY id DESC LIMIT 1`,
    [contactId, viewerId],
  );
  // What this teammate's profile is built from, and when they last heard from the contact.
  const last = visible.emailIds.length
    ? await q1<{ at: string | null }>(`SELECT max(sent_at) AS at FROM emails WHERE id = ANY($1) AND noise IS NULL`, [visible.emailIds])
    : null;
  const lastMeeting = visible.transcriptIds.length
    ? await q1<{ at: string | null }>(`SELECT max(start_at) AS at FROM meetings WHERE transcript_id = ANY($1)`, [visible.transcriptIds])
    : null;
  const dates = [last?.at, lastMeeting?.at].filter(Boolean).map((d) => new Date(d as string).toISOString());
  return {
    contact,
    profile,
    empty: visible.empty,
    activity: {
      emails: visible.emailIds.length,
      meetings: visible.transcriptIds.length,
      notes: visible.insightIds.length,
      lastContact: dates.sort().at(-1) ?? null,
    },
    version: p?.version ?? 0,
    updatedAt: p?.updated_at ?? null,
    lastChange: lastVersion ? { summary: lastVersion.summary, created_at: lastVersion.created_at, mode: lastVersion.mode } : null,
    refs: viewerId === TEAM && reader ? await teamRefs([...refs], reader, contactId) : await describeRefs([...refs], visible),
    view: viewerId === TEAM ? ("team" as const) : ("mine" as const),
    status: {
      // Only an active lease means work is running; "processing" rows without
      // one are orphans that the next worker re-queues.
      working: Boolean(p?.locked),
      pending: (counts?.pending ?? 0) + (p?.locked ? 0 : (counts?.processing ?? 0)),
      failed: counts?.failed ?? 0,
      lastError: p?.last_error ?? null,
      llmConfigured: llmConfigured(),
      model: modelName(),
    },
  };
}

/** Does this viewer's profile need work? Missing, queued, or its visible sources changed (cache key). */
export async function shouldProcess(pair: Pair, visible?: VisibleContext) {
  const row = await q1(
    `SELECT p.data IS NULL AS needs_build, p.last_error, p.source_hash,
       (p.lock_until IS NOT NULL AND p.lock_until > now()) AS locked,
       (SELECT count(*)::int FROM viewer_changes
         WHERE contact_id = $1 AND viewer_id = $2 AND status IN ('pending','processing')) AS queued
     FROM viewer_profiles p WHERE p.contact_id = $1 AND p.viewer_id = $2`,
    [pair.contactId, pair.viewerId],
  );
  if (!row || row.locked) return false;
  if (!llmConfigured()) {
    // The empty state needs no model: still produce it.
    const ctx = visible ?? (await getVisibleContext(pair.viewerId, pair.contactId));
    return ctx.empty && (row.needs_build || row.source_hash !== ctx.hash);
  }
  if (row.last_error?.startsWith("No model is configured")) {
    await q(`UPDATE viewer_profiles SET last_error = NULL, last_error_at = NULL WHERE contact_id = $1 AND viewer_id = $2`, [
      pair.contactId,
      pair.viewerId,
    ]);
    await q(
      `UPDATE viewer_changes SET status = 'pending', detail = NULL WHERE contact_id = $1 AND viewer_id = $2 AND status = 'failed'`,
      [pair.contactId, pair.viewerId],
    );
    return true;
  }
  if (row.last_error) return false; // wait for an explicit retry, protects rate limits
  if (row.needs_build || row.queued > 0) return true;
  const ctx = visible ?? (await getVisibleContext(pair.viewerId, pair.contactId));
  return row.source_hash !== ctx.hash;
}

/** This viewer's own History: their versions, and only the changes queued for them. */
export async function activity(contactId: string, viewerId: string) {
  const versions = await q(
    `SELECT id, version, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms, created_at
     FROM viewer_profile_versions WHERE contact_id = $1 AND viewer_id = $2 ORDER BY id DESC LIMIT 50`,
    [contactId, viewerId],
  );
  const changes = await q(
    `SELECT id, kind, ref_id, label, status, detail, version, created_at, processed_at
     FROM viewer_changes WHERE contact_id = $1 AND viewer_id = $2 ORDER BY id DESC LIMIT 100`,
    [contactId, viewerId],
  );
  const totals = await q1(
    `SELECT coalesce(sum(tokens_in),0)::int AS tokens_in, coalesce(sum(tokens_out),0)::int AS tokens_out,
            count(*) FILTER (WHERE model IS NOT NULL)::int AS calls
     FROM viewer_profile_versions WHERE contact_id = $1 AND viewer_id = $2`,
    [contactId, viewerId],
  );
  // A deleted note is purged: History says a note was deleted, never which one.
  for (const c of changes) if (c.kind === "note_deleted") c.ref_id = null;
  return { versions, changes, totals };
}

export async function notesFor(contactId: string, viewerId: string) {
  const rows = await q(
    `SELECT id, user_id, author_name, kind, text, target_claim_id, created_at, updated_at, previous_text IS NOT NULL AS edited
     FROM insights WHERE contact_id = $1 AND deleted_at IS NULL ORDER BY coalesce(updated_at, created_at) DESC`,
    [contactId],
  );
  return rows
    .filter((r) => canViewInsight(viewerId, r))
    .map((r) => ({
      id: r.id,
      authorId: r.user_id,
      author: r.author_name,
      kind: r.kind,
      text: r.text,
      targetClaimId: r.target_claim_id,
      at: r.updated_at || r.created_at,
      edited: r.edited,
      mine: r.user_id === viewerId,
    }));
}

/** A recorded meeting is a fact, not an inference: it goes on the calendar as is. */
function meetingDay(at: Date, tz: string) {
  const zone = tz || "UTC";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);
  return { date, time };
}

type Who = { name: string; company: string };

async function recordedMeetings(contactId: string, who: Who, visible: VisibleContext) {
  if (!visible.transcriptIds.length) return [];
  const rows = await q(
    `SELECT m.*, (SELECT min(ordinal) FROM transcript_entries t WHERE t.transcript_id = m.transcript_id) AS first_line
     FROM meetings m WHERE m.start_at IS NOT NULL AND m.transcript_id = ANY($1)`,
    [visible.transcriptIds],
  );
  return rows.map((m) => {
    const { date, time } = meetingDay(new Date(m.start_at), m.timezone);
    const people = ((m.attendees ?? []) as { name: string }[]).map((a) => a.name);
    return {
      id: `m_${m.id}`,
      title: m.title as string,
      start: date,
      end: null,
      time,
      kind: "meeting" as const,
      detail: people.length ? `Recorded meeting with ${people.join(", ")}.` : "Recorded meeting.",
      sources: m.first_line != null ? [`${m.transcript_id}#${m.first_line}`] : [],
      updatedIn: 0,
      recorded: true,
      contactId,
      contactName: who.name,
      company: who.company,
    };
  });
}

/** Out-of-office replies in the viewer's own mailbox: filtered from the profile, but their dates belong on the calendar. */
async function autoReplyAbsences(contactId: string, who: Who, visible: VisibleContext) {
  if (!visible.emailIds.length) return [];
  const rows = await q(
    `SELECT e.id, e.body_text, e.sent_at FROM emails e
     JOIN contacts c ON c.id = $1 AND lower(c.email) = lower(e.from_email)
     WHERE e.noise = 'auto_reply' AND e.id = ANY($2)`,
    [contactId, visible.emailIds],
  );
  return rows.flatMap((r) => {
    const win = parseOutOfOffice(r.body_text ?? "", r.sent_at);
    if (!win) return [];
    return [
      {
        id: `ooo_${r.id}`,
        title: "Out of office",
        start: win.start,
        end: win.end === win.start ? null : win.end,
        time: null,
        kind: "away" as const,
        detail: "From their automatic reply. Plan around it: no meetings or deadlines on these dates.",
        sources: [r.id as string],
        updatedIn: 0,
        recorded: true,
        contactId,
        contactName: who.name,
        company: who.company,
      },
    ];
  });
}

/** The viewer's calendar: their own profiles' events plus meetings they attended and auto-replies they received. */
export async function calendar(viewerId: string) {
  const contacts = await q(
    `SELECT c.id, c.name, c.company, p.data FROM contacts c
     LEFT JOIN viewer_profiles p ON p.contact_id = c.id AND p.viewer_id = $1 ORDER BY c.sort`,
    [viewerId],
  );
  const overlaps = (a: { start: string; end: string | null }, b: { start: string; end: string | null }) =>
    a.start <= (b.end ?? b.start) && b.start <= (a.end ?? a.start);
  const transcriptOf = (s: string) => s.split("#")[0];
  const events = [];
  for (const c of contacts) {
    const who = { name: c.name as string, company: c.company as string };
    const visible = await getVisibleContext(viewerId, c.id);
    if (visible.empty) continue;
    const meetings = await recordedMeetings(c.id, who, visible);
    const absences = await autoReplyAbsences(c.id, who, visible);
    const extracted = (((c.data as Profile | null)?.events ?? []) as CalEvent[]).map((e) => ({
      ...neutralAway(e),
      recorded: false,
      contactId: c.id as string,
      contactName: who.name,
      company: who.company,
    }));
    events.push(
      ...meetings,
      ...absences,
      ...extracted.filter(
        (e) =>
          !(e.kind === "away" && absences.some((a) => overlaps(a, e))) &&
          !(
            e.kind === "meeting" &&
            meetings.some(
              (m) => m.start === e.start || e.sources.some((s) => m.sources.some((ms) => transcriptOf(ms) === transcriptOf(s))),
            )
          ),
      ),
    );
  }
  events.sort((a, b) => a.start.localeCompare(b.start));
  const pending = await q(
    `SELECT c.id FROM contacts c JOIN viewer_profiles p ON p.contact_id = c.id AND p.viewer_id = $1
     WHERE (p.data IS NULL AND p.last_error IS NULL) OR (p.lock_until IS NOT NULL AND p.lock_until > now())
        OR EXISTS (SELECT 1 FROM viewer_changes ch WHERE ch.contact_id = c.id AND ch.viewer_id = $1 AND ch.status IN ('pending','processing'))`,
    [viewerId],
  );
  const failed = await q(
    `SELECT c.name FROM contacts c JOIN viewer_profiles p ON p.contact_id = c.id AND p.viewer_id = $1
     WHERE p.last_error IS NOT NULL AND (p.lock_until IS NULL OR p.lock_until < now())`,
    [viewerId],
  );
  return { events, building: pending.length, failed: failed.map((r) => r.name as string) };
}
