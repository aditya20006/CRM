import { q, q1 } from "./db";
import { describeRefs } from "./evidence";
import { llmConfigured, modelName } from "./llm";
import { SECTION_KEYS, type CalEvent, type Profile, type VersionDiff } from "./types";
import { PRIVATE_REASON, awayTitle, cleanText } from "./text";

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
     FROM insights WHERE contact_id = $1 AND deleted_at IS NULL ORDER BY coalesce(updated_at, created_at) DESC`,
    [contactId],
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

/** Every contact's calendar items the viewer may see, for the shared calendar. */
export async function calendar(viewerId: string) {
  const rows = await q(
    `SELECT c.id, c.name, c.company, p.data FROM contacts c JOIN profiles p ON p.contact_id = c.id
     WHERE p.data IS NOT NULL ORDER BY c.sort`,
  );
  const all = rows.flatMap((r) =>
    (((r.data as Profile).events ?? []) as CalEvent[]).map((e) => ({
      ...e,
      ...neutralAway(e),
      contactId: r.id,
      contactName: r.name,
      company: r.company,
    })),
  );
  const info = await describeRefs([...new Set(all.flatMap((e) => e.sources))], viewerId);
  const events = all
    .filter((e) => !e.confidential || e.sources.some((s) => info[s]?.accessible))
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