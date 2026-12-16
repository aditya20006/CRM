import { q, q1 } from "./db";
import { describeRefs } from "./evidence";
import { llmConfigured, modelName } from "./llm";
import { SECTION_KEYS, type CalEvent, type Profile, type VersionDiff } from "./types";
import { PRIVATE_REASON, awayTitle, cleanText } from "./text";
import { parseOutOfOffice } from "./ooo";

/** Absences never reveal why (also for events saved before this rule existed). */
const neutralAway = (e: CalEvent): CalEvent =>
  e.kind === "away"
    ? { ...e, title: awayTitle(e.title), detail: e.detail && !PRIVATE_REASON.test(e.detail) ? e.detail : null }
    : e;

export async function listContacts() {
  return q(
    `SELECT c.id, c.name, c.company, c.title, p.version, p.updated_at, p.last_error,
       (p.lock_until IS NOT NULL AND p.lock_until > now()) AS locked,
       (SELECT count(*)::int FROM changes ch WHERE ch.contact_id = c.id AND ch.status IN ('pending','processing')) AS queued
     FROM contacts c LEFT JOIN profiles p ON p.contact_id = c.id ORDER BY c.sort`,
  );
}

export async function contactState(contactId: string, viewerId: string) {
  const contact = await q1(`SELECT * FROM contacts WHERE id = $1`, [contactId]);
  if (!contact) return null;
  const p = await q1(
    `SELECT version, data, updated_at, last_error, last_error_at,
       (lock_until IS NOT NULL AND lock_until > now()) AS locked
     FROM profiles WHERE contact_id = $1`,
    [contactId],
  );
  const counts = await q1<{ pending: number; processing: number; failed: number }>(
    `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'processing')::int AS processing,
            count(*) FILTER (WHERE status = 'failed')::int AS failed
     FROM changes WHERE contact_id = $1`,
    [contactId],
  );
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
    (profile.events ?? []).forEach((e) => e.sources.forEach((r) => refs.add(r)));
  }
  const lastVersion = await q1(
    `SELECT summary, created_at, mode, diff FROM profile_versions WHERE contact_id = $1 AND data IS NOT NULL ORDER BY id DESC LIMIT 1`,
    [contactId],
  );
  for (const r of restrictedRefs(lastVersion?.diff)) refs.add(r);
  const info = await describeRefs([...refs], viewerId);
  const canSee = (sources: string[]) => sources.some((r) => info[r]?.accessible);
  if (profile) {
    // Confidential claims reach only teammates who were part of that conversation.
    for (const k of SECTION_KEYS) profile.sections[k] = profile.sections[k].filter((c) => !c.confidential || canSee(c.sources));
    profile.events = (profile.events ?? []).filter((e) => !e.confidential || canSee(e.sources)).map(neutralAway);
  }
  let lastChange = null;
  if (lastVersion) {
    const { hidden } = redactDiff(lastVersion.diff, canSee);
    lastChange = { summary: hidden ? "Profile updated." : lastVersion.summary, created_at: lastVersion.created_at, mode: lastVersion.mode };
  }
  return {
    contact,
    profile,
    version: p?.version ?? 0,
    updatedAt: p?.updated_at ?? null,
    lastChange,
    refs: info,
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

export async function shouldProcess(contactId: string) {
  const row = await q1(
    `SELECT p.data IS NULL AS needs_build, p.last_error,
       (p.lock_until IS NOT NULL AND p.lock_until > now()) AS locked,
       (SELECT count(*)::int FROM changes WHERE contact_id = $1 AND status IN ('pending','processing')) AS queued
     FROM profiles p WHERE p.contact_id = $1`,
    [contactId],
  );
  if (!row || row.locked || !llmConfigured()) return false;
  if (row.last_error?.startsWith("No model is configured")) {
    // A key has been added since that failure: clear it and resume.
    await q(`UPDATE profiles SET last_error = NULL, last_error_at = NULL WHERE contact_id = $1`, [contactId]);
    await q(`UPDATE changes SET status = 'pending', detail = NULL WHERE contact_id = $1 AND status = 'failed'`, [contactId]);
    return true;
  }
  if (row.last_error) return false; // wait for an explicit retry, protects rate limits
  return row.needs_build || row.queued > 0;
}

function restrictedRefs(diff: VersionDiff | null | undefined) {
  if (!diff) return [];
  return [...diff.added, ...diff.updated, ...diff.removed, ...(diff.eventsAdded ?? []), ...(diff.eventsRemoved ?? [])].flatMap(
    (e) => e.restricted ?? [],
  );
}

/** Drops history entries about confidential claims the viewer may not see. */
function redactDiff(diff: VersionDiff | null | undefined, canSee: (refs: string[]) => boolean) {
  if (!diff) return { diff, hidden: 0 };
  const ok = (e: { restricted?: string[] }) => !e.restricted || canSee(e.restricted);
  const next: VersionDiff = {
    ...diff,
    added: diff.added.filter(ok),
    updated: diff.updated.filter(ok),
    removed: diff.removed.filter(ok),
    eventsAdded: (diff.eventsAdded ?? []).filter(ok),
    eventsRemoved: (diff.eventsRemoved ?? []).filter(ok),
  };
  const size = (d: VersionDiff) =>
    d.added.length + d.updated.length + d.removed.length + (d.eventsAdded?.length ?? 0) + (d.eventsRemoved?.length ?? 0);
  return { diff: next, hidden: size(diff) - size(next) };
}

export async function activity(contactId: string, viewerId: string) {
  const versions = await q(
    `SELECT id, version, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms, created_at
     FROM profile_versions WHERE contact_id = $1 ORDER BY id DESC LIMIT 50`,
    [contactId],
  );
  const changes = await q(
    `SELECT id, kind, ref_id, label, status, detail, version, created_at, processed_at
     FROM changes WHERE contact_id = $1 ORDER BY id DESC LIMIT 100`,
    [contactId],
  );
  const totals = await q1(
    `SELECT coalesce(sum(tokens_in),0)::int AS tokens_in, coalesce(sum(tokens_out),0)::int AS tokens_out,
            count(*) FILTER (WHERE model IS NOT NULL)::int AS calls
     FROM profile_versions WHERE contact_id = $1`,
    [contactId],
  );
  const allChanges = await q(`SELECT id, ref_id, kind FROM changes WHERE contact_id = $1`, [contactId]);
  const refOf = new Map(allChanges.map((c) => [c.id, c.ref_id as string]));
  const info = await describeRefs(
    [...new Set([...versions.flatMap((v) => restrictedRefs(v.diff)), ...allChanges.map((c) => c.ref_id).filter(Boolean)])],
    viewerId,
  );
  const canSee = (sources: string[]) => sources.some((r) => info[r]?.accessible);
  // Activity from conversations the viewer wasn't part of is not listed at all.
  // Deleted notes are not in `info`; their rows stay visible (they only say a note was deleted).
  const hiddenRef = (ref: string | null | undefined) => Boolean(ref && info[ref] && !info[ref].accessible);
  for (const v of versions) {
    const { diff, hidden } = redactDiff(v.diff, canSee);
    v.diff = diff;
    const trigger = (v.trigger ?? []) as { id: number }[];
    const visibleTrigger = trigger.filter((t) => !hiddenRef(refOf.get(t.id)));
    if (hidden) v.summary = "Profile updated.";
    v.trigger = visibleTrigger;
  }
  return { versions, changes: changes.filter((c) => !hiddenRef(c.ref_id)), totals };
}

export async function notesFor(contactId: string, viewerId: string) {
  const rows = await q(
    `SELECT id, user_id, author_name, kind, text, target_claim_id, created_at, updated_at, previous_text IS NOT NULL AS edited
     FROM insights WHERE contact_id = $1 AND user_id = $2 AND deleted_at IS NULL ORDER BY coalesce(updated_at, created_at) DESC`,
    [contactId, viewerId],
  );
  return rows.map((r) => ({
    id: r.id,
    authorId: r.user_id,
    author: r.author_name,
    kind: r.kind,
    text: r.user_id === viewerId ? r.text : null,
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

async function recordedMeetings(contacts: Map<string, { name: string; company: string }>) {
  const rows = await q(
    `SELECT m.*, (SELECT min(ordinal) FROM transcript_entries t WHERE t.transcript_id = m.transcript_id) AS first_line
     FROM meetings m WHERE m.start_at IS NOT NULL`,
  );
  return rows.flatMap((m) =>
    ((m.contact_ids ?? []) as string[])
      .filter((cid) => contacts.has(cid))
      .map((cid) => {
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
          sources: m.transcript_id && m.first_line != null ? [`${m.transcript_id}#${m.first_line}`] : [],
          confidential: false,
          updatedIn: 0,
          recorded: true,
          contactId: cid,
          contactName: contacts.get(cid)!.name,
          company: contacts.get(cid)!.company,
        };
      }),
  );
}

/** Out-of-office replies are filtered from the profile, but their dates belong on the calendar. */
async function autoReplyAbsences(contacts: Map<string, { name: string; company: string }>) {
  const rows = await q(
    `SELECT e.id, e.body_text, e.sent_at, l.contact_id FROM emails e
     JOIN contact_email_links l ON l.email_id = e.id
     JOIN contacts c ON c.id = l.contact_id AND lower(c.email) = lower(e.from_email)
     WHERE e.noise = 'auto_reply'`,
  );
  return rows.flatMap((r) => {
    const win = parseOutOfOffice(r.body_text ?? "", r.sent_at);
    const contact = contacts.get(r.contact_id);
    if (!win || !contact) return [];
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
        confidential: false,
        updatedIn: 0,
        recorded: true,
        contactId: r.contact_id as string,
        contactName: contact.name,
        company: contact.company,
      },
    ];
  });
}

/** Every contact's calendar items the viewer may see, for the shared calendar. */
export async function calendar(viewerId: string) {
  const rows = await q(
    `SELECT c.id, c.name, c.company, p.data FROM contacts c JOIN profiles p ON p.contact_id = c.id
     WHERE p.data IS NOT NULL ORDER BY c.sort`,
  );
  const extracted = rows.flatMap((r) =>
    (((r.data as Profile).events ?? []) as CalEvent[]).map((e) => ({
      ...e,
      ...neutralAway(e),
      recorded: false,
      contactId: r.id,
      contactName: r.name,
      company: r.company,
    })),
  );
  const contacts = new Map(
    (await q(`SELECT id, name, company FROM contacts`)).map((r) => [r.id as string, { name: r.name as string, company: r.company as string }]),
  );
  const meetings = await recordedMeetings(contacts);
  const absences = await autoReplyAbsences(contacts);
  const overlaps = (a: { start: string; end: string | null }, b: { start: string; end: string | null }) =>
    a.start <= (b.end ?? b.start) && b.start <= (a.end ?? a.start);
  // The model often lists a recorded meeting too; keep the recorded one.
  const transcriptOf = (s: string) => s.split("#")[0];
  const all = [
    ...meetings,
    ...absences,
    ...extracted.filter(
      (e) =>
        // The auto-reply states the exact absence; drop the model's overlapping guess.
        !(e.kind === "away" && absences.some((a) => a.contactId === e.contactId && overlaps(a, e))) &&
        !(
          e.kind === "meeting" &&
          meetings.some(
            (m) =>
              m.contactId === e.contactId &&
              (m.start === e.start || e.sources.some((s) => m.sources.some((ms) => transcriptOf(ms) === transcriptOf(s)))),
          )
        ),
    ),
  ];
  const info = await describeRefs([...new Set(all.flatMap((e) => e.sources))], viewerId);
  // Each teammate's calendar comes from their own mail: an entry shows only when
  // they can open at least one of its sources (an email they were on, a meeting
  // they attended, their own note).
  const events = all
    .filter((e) => e.sources.some((s) => info[s]?.accessible))
    .map((e) => ({ ...e, sources: e.sources.filter((s) => info[s]?.accessible) }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const pending = await q(
    `SELECT c.id FROM contacts c JOIN profiles p ON p.contact_id = c.id
     WHERE (p.data IS NULL AND p.last_error IS NULL) OR (p.lock_until IS NOT NULL AND p.lock_until > now())
        OR EXISTS (SELECT 1 FROM changes ch WHERE ch.contact_id = c.id AND ch.status IN ('pending','processing'))`,
  );
  const failed = await q(
    `SELECT c.name FROM contacts c JOIN profiles p ON p.contact_id = c.id
     WHERE p.last_error IS NOT NULL AND (p.lock_until IS NULL OR p.lock_until < now())`,
  );
  return { events, building: pending.length, failed: failed.map((r) => r.name as string) };
}