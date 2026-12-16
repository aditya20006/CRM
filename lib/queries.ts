import { q, q1 } from "./db";
import { describeRefs } from "./evidence";
import { llmConfigured, modelName } from "./llm";
import { SECTION_KEYS, type Profile } from "./types";
import { cleanText } from "./text";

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
  }
  const lastVersion = await q1(
    `SELECT summary, created_at, mode FROM profile_versions WHERE contact_id = $1 AND data IS NOT NULL ORDER BY id DESC LIMIT 1`,
    [contactId],
  );
  return {
    contact,
    profile,
    version: p?.version ?? 0,
    updatedAt: p?.updated_at ?? null,
    lastChange: lastVersion,
    refs: await describeRefs([...refs], viewerId),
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

export async function activity(contactId: string) {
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
  return { versions, changes, totals };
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
