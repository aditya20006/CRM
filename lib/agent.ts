import { randomUUID } from "node:crypto";
import { q, q1, type Row } from "./db";
import { PRIVATE_REASON, awayTitle, cleanText } from "./text";
import { buildEvidence, getContact, unverifiedContactLines, validRefs, type Contact } from "./evidence";
import { completeJson, llmConfigured } from "./llm";
import { fullBuildPrompt, patchPrompt } from "./prompts";
import { NOISE_LABEL } from "./clean";
import {
  LlmClaimSchema,
  LlmEventSchema,
  LlmFullSchema,
  LlmOpSchema,
  LlmPatchSchema,
  SECTION_KEYS,
  type CalEvent,
  type Claim,
  type Profile,
  type SectionKey,
  type VersionDiff,
} from "./types";

const LOCK_SECONDS = 240;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Locking: one writer per contact, safe across serverless instances.  */
/* ------------------------------------------------------------------ */

async function acquireLock(contactId: string, token: string) {
  return q1(
    `UPDATE profiles SET lock_token = $2, lock_until = now() + ($3 || ' seconds')::interval
     WHERE contact_id = $1 AND (lock_until IS NULL OR lock_until < now())
     RETURNING contact_id`,
    [contactId, token, String(LOCK_SECONDS)],
  );
}

async function extendLock(contactId: string, token: string) {
  await q(
    `UPDATE profiles SET lock_until = now() + ($3 || ' seconds')::interval WHERE contact_id = $1 AND lock_token = $2`,
    [contactId, token, String(LOCK_SECONDS)],
  );
}

/** Another worker took over this contact (our lock expired). Not a failure: it finishes the job. */
class LockLost extends Error {}

async function releaseLock(contactId: string, token: string) {
  await q(`UPDATE profiles SET lock_token = NULL, lock_until = NULL WHERE contact_id = $1 AND lock_token = $2`, [
    contactId,
    token,
  ]);
}

/* ------------------------------------------------------------------ */
/* Change queue                                                        */
/* ------------------------------------------------------------------ */

export async function enqueueChange(
  contactId: string,
  kind: string,
  refId: string | null,
  label: string,
  payload: Record<string, unknown> = {},
) {
  await q(`INSERT INTO changes (contact_id, kind, ref_id, label, payload) VALUES ($1, $2, $3, $4, $5)`, [
    contactId,
    kind,
    refId,
    label,
    JSON.stringify(payload),
  ]);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function emptyProfile(): Profile {
  return {
    summary: { text: "", sources: [], updatedIn: 0 },
    sections: Object.fromEntries(SECTION_KEYS.map((k) => [k, []])) as unknown as Record<SectionKey, Claim[]>,
    nextId: 1,
    events: [],
  };
}

function toClaim(
  raw: unknown,
  valid: Set<string>,
  section: SectionKey,
  id: string,
  version: number,
  unverified: Set<string> = new Set(),
): Claim | null {
  const parsed = LlmClaimSchema.safeParse(raw);
  if (!parsed.success) return null;
  const c = parsed.data;
  const sources = [...new Set(c.sources.filter((s) => valid.has(s)))];
  // Grounding gate: every claim except open questions must cite real evidence.
  if (!sources.length && section !== "openQuestions") return null;
  // Speaker gate: "the contact said it" needs at least one source that is not
  // an unverified transcript line; otherwise it is shown as unconfirmed.
  const onlyUnverified = sources.length > 0 && sources.every((s) => unverified.has(s));
  const text = cleanText(c.text);
  if (text.length < 3) return null;
  return {
    id,
    text,
    sources,
    basis: c.basis,
    confidence: c.basis === "contact" && onlyUnverified ? "low" : c.confidence,
    asOf: c.asOf && /^\d{4}-\d{2}-\d{2}/.test(c.asOf) ? c.asOf.slice(0, 10) : null,
    person: section === "relationships" ? (c.person ?? null) : null,
    updatedIn: version,
    urgency: c.urgency,
    confidential: c.confidential,
  };
}

/** History entries for confidential claims keep their sources, so other teammates never see them. */
const restrictedOf = (...claims: (Claim | undefined)[]) => {
  const conf = claims.filter((c): c is Claim => Boolean(c?.confidential));
  return conf.length ? { restricted: [...new Set(conf.flatMap((c) => c.sources))] } : {};
};

function renderProfileForPatch(p: Profile) {
  const lines = [`SUMMARY: ${p.summary.text} (sources: ${p.summary.sources.join(", ") || "none"})`];
  for (const key of SECTION_KEYS) {
    lines.push(`## ${key}`);
    if (!p.sections[key].length) lines.push("(empty)");
    for (const c of p.sections[key]) {
      lines.push(
        `[${c.id}] ${c.person ? `${c.person}: ` : ""}${c.text} (basis=${c.basis}; asOf=${c.asOf ?? "?"}; urgency=${c.urgency ?? "normal"}${c.confidential ? "; CONFIDENTIAL" : ""}; sources: ${c.sources.join(", ") || "none"})`,
      );
    }
  }
  lines.push("## events");
  if (!p.events?.length) lines.push("(none)");
  for (const e of p.events ?? []) {
    lines.push(
      `[${e.id}] ${e.kind} "${e.title}" ${eventWhen(e)}${e.confidential ? " (CONFIDENTIAL)" : ""} (sources: ${e.sources.join(", ")})`,
    );
  }
  return lines.join("\n");
}

function findClaim(p: Profile, id: string): { section: SectionKey; index: number } | null {
  for (const key of SECTION_KEYS) {
    const index = p.sections[key].findIndex((c) => c.id === id);
    if (index !== -1) return { section: key, index };
  }
  return null;
}

const emptyDiff = (): VersionDiff => ({ added: [], updated: [], removed: [], summaryChanged: false, eventsAdded: [], eventsRemoved: [] });
const diffSize = (d: VersionDiff) =>
  d.added.length +
  d.updated.length +
  d.removed.length +
  (d.eventsAdded?.length ?? 0) +
  (d.eventsRemoved?.length ?? 0) +
  (d.summaryChanged ? 1 : 0);

/** Grounded calendar item, or null when it has no valid source or date. */
function toEvent(raw: unknown, valid: Set<string>, id: string, version: number): CalEvent | null {
  const parsed = LlmEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const e = parsed.data;
  const sources = [...new Set(e.sources.filter((s) => valid.has(s)))];
  if (!sources.length) return null;
  const start = e.start.slice(0, 10);
  let end = e.end ? e.end.slice(0, 10) : null;
  if (Number.isNaN(Date.parse(start)) || (end && Number.isNaN(Date.parse(end)))) return null;
  if (end && end <= start) end = null;
  let title = cleanText(e.title);
  if (title.length < 2) return null;
  // The reason for an absence is private (family, health...). Models don't always
  // follow that rule, so "away" titles are fixed wording, never model text.
  let detail = e.detail ? cleanText(e.detail) : null;
  // A business window the model mislabelled as an absence keeps its real name.
  if (e.kind === "away" && /black friday|cyber monday|bfcm|peak|freeze|blackout|cutover|go-?live|launch|release|migration|sale/i.test(e.title)) {
    e.kind = "deadline";
  }
  // A "meeting" spread over weeks is a proposal without a date yet: show it once.
  // A "session/call window" is still a meeting to be scheduled, not a deadline.
  const isMeetingLike = e.kind === "meeting" || /\b(session|call|meeting|workshop|whiteboard|demo|sync|review)\b/i.test(e.title);
  if (isMeetingLike && e.kind !== "away" && end && (Date.parse(end) - Date.parse(start)) / 86_400_000 > 3) {
    e.kind = "meeting";
    end = null;
    title = title.replace(/\s*\bwindow\b/i, "");
    if (!/to be confirmed|tbc|tbd/i.test(title)) title = `${title} (date to be confirmed)`;
  }
  if (e.kind === "away") {
    title = awayTitle(e.title);
    if (detail && PRIVATE_REASON.test(detail)) detail = null;
  }
  return { id, title, start, end, time: e.time?.trim() || null, detail, kind: e.kind, sources, confidential: e.confidential, updatedIn: version };
}

export const eventWhen = (e: { start: string; end: string | null; time: string | null }) =>
  `${e.start}${e.end ? ` to ${e.end}` : ""}${e.time ? ` ${e.time}` : ""}`;

// Calendars are per teammate, so a calendar change in History is shown only to
// those who can open one of its sources.
const eventRestricted = (e: CalEvent) => ({ restricted: e.sources });

async function saveVersion(args: {
  contactId: string;
  token: string;
  profile: Profile;
  version: number;
  summary: string;
  diff: VersionDiff | null;
  changes: Row[];
  mode: "build" | "update" | "rules";
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
}) {
  const updated = await q1(
    `UPDATE profiles SET data = $2, version = $3, updated_at = now(), last_error = NULL, last_error_at = NULL
     WHERE contact_id = $1 AND lock_token = $4 RETURNING version`,
    [args.contactId, JSON.stringify(args.profile), args.version, args.token],
  );
  if (!updated) throw new LockLost("Another worker took over this profile.");
  await q(
    `INSERT INTO profile_versions (contact_id, version, data, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      args.contactId,
      args.version,
      JSON.stringify(args.profile),
      args.summary,
      JSON.stringify(args.diff),
      JSON.stringify(args.changes.map((c) => ({ id: c.id, kind: c.kind, label: c.label }))),
      args.mode,
      args.tokensIn,
      args.tokensOut,
      args.model,
      args.durationMs,
    ],
  );
}

async function markChanges(ids: number[], status: string, detail: string | null, version: number | null) {
  if (!ids.length) return;
  await q(`UPDATE changes SET status = $2, detail = $3, version = $4, processed_at = now() WHERE id = ANY($1)`, [
    ids,
    status,
    detail,
    version,
  ]);
}

/* ------------------------------------------------------------------ */
/* Full build: one LLM call over the cleaned, de-duplicated history.   */
/* ------------------------------------------------------------------ */

async function fullBuild(contact: Contact, token: string, currentVersion: number, changes: Row[]) {
  const started = Date.now();
  const evidence = await buildEvidence(contact);
  const { system, user } = fullBuildPrompt(contact, today(), evidence.text);
  await extendLock(contact.id, token);
  const result = await completeJson(system, user, (v) => LlmFullSchema.parse(v), { maxTokens: 10000 });
  const version = currentVersion + 1;
  const profile = emptyProfile();
  const unverified = await unverifiedContactLines(contact);
  for (const key of SECTION_KEYS) {
    for (const raw of result.value.sections[key] ?? []) {
      const claim = toClaim(raw, evidence.refs, key, `c${profile.nextId}`, version, unverified);
      if (claim) {
        profile.sections[key].push(claim);
        profile.nextId++;
      }
    }
  }
  profile.events = [];
  for (const raw of result.value.events ?? []) {
    const ev = toEvent(raw, evidence.refs, `e${profile.nextId}`, version);
    if (ev && !profile.events.some((x) => x.start === ev.start && x.title.toLowerCase() === ev.title.toLowerCase())) {
      profile.events.push(ev);
      profile.nextId++;
    }
  }
  profile.summary = {
    text: cleanText(result.value.summary.text),
    sources: result.value.summary.sources.filter((s) => evidence.refs.has(s)),
    updatedIn: version,
  };
  const { emails, transcriptLines, notes, skippedEmails } = evidence.counts;
  const summary = `Built from ${emails} emails, ${transcriptLines} transcript lines and ${notes} notes${
    skippedEmails ? ` (${skippedEmails} automated emails filtered out)` : ""
  }.`;
  await saveVersion({
    contactId: contact.id,
    token,
    profile,
    version,
    summary,
    diff: null,
    changes,
    mode: "build",
    model: result.model,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    durationMs: Date.now() - started,
  });
  await markChanges(
    changes.map((c) => c.id),
    "done",
    "Included in full rebuild",
    version,
  );
}

/* ------------------------------------------------------------------ */
/* Incremental update: rules first, then one small LLM patch call.     */
/* ------------------------------------------------------------------ */

async function incrementalUpdate(contact: Contact, token: string, row: Row, changes: Row[]) {
  const started = Date.now();
  const current = row.data as Profile;
  const version = row.version + 1;
  const profile: Profile = structuredClone(current);
  const diff = emptyDiff();

  const emailIds: string[] = [];
  const transcriptIds: string[] = [];
  const insightIds: string[] = [];
  const deletedIds: string[] = [];
  const skipped: { id: number; detail: string }[] = [];
  const llmChanges: Row[] = [];
  const ruleChanges: Row[] = [];
  const notes: string[] = [];

  for (const ch of changes) {
    if (ch.kind === "email_added") {
      const e = await q1(`SELECT noise FROM emails WHERE id = $1`, [ch.ref_id]);
      if (!e) skipped.push({ id: ch.id, detail: "Email no longer exists" });
      else if (e.noise)
        skipped.push({
          id: ch.id,
          detail: `${NOISE_LABEL[e.noise as keyof typeof NOISE_LABEL]}. Filtered without calling the model.`,
        });
      else {
        emailIds.push(ch.ref_id);
        llmChanges.push(ch);
      }
    } else if (ch.kind === "transcript_added") {
      transcriptIds.push(ch.ref_id);
      llmChanges.push(ch);
    } else if (ch.kind === "note_added" || ch.kind === "note_updated") {
      const n = await q1(`SELECT deleted_at, target_claim_id, text FROM insights WHERE id = $1`, [ch.ref_id]);
      if (!n || n.deleted_at) {
        deletedIds.push(ch.ref_id);
        ruleChanges.push(ch);
      } else {
        insightIds.push(ch.ref_id);
        llmChanges.push(ch);
        if (ch.kind === "note_updated") {
          const citing = SECTION_KEYS.flatMap((k) => profile.sections[k]).filter((c) => c.sources.includes(ch.ref_id));
          if (citing.length)
            notes.push(
              `Note ${ch.ref_id} was edited. Claims that cited it: ${citing.map((c) => `[${c.id}]`).join(", ")}. Re-check them against the new text.`,
            );
        }
        if (n.target_claim_id) {
          const hit = findClaim(profile, n.target_claim_id);
          if (hit)
            notes.push(
              `${ch.ref_id} is a correction of claim [${n.target_claim_id}] ("${profile.sections[hit.section][hit.index].text}"). Apply it to that claim (update or remove), and fix any other claim it contradicts.`,
            );
        }
      }
    } else if (ch.kind === "note_deleted") {
      deletedIds.push(ch.ref_id);
      ruleChanges.push(ch);
    }
  }

  // ---- Deterministic: drop citations to deleted notes; drop claims left unsupported.
  // Claims that still have other sources may have been shaped by the deleted
  // note, so those (and only those) are sent to the model for a re-check.
  let citationsDropped = 0;
  const recheck: string[] = [];
  if (deletedIds.length) {
    const del = new Set(deletedIds);
    for (const key of SECTION_KEYS) {
      profile.sections[key] = profile.sections[key].filter((c) => {
        if (!c.sources.some((s) => del.has(s))) return true;
        c.sources = c.sources.filter((s) => !del.has(s));
        citationsDropped++;
        if (c.sources.length === 0) {
          diff.removed.push({ section: key, text: c.text, reason: "Its only source, a teammate note, was deleted.", ...(c.confidential ? { restricted: deletedIds } : {}) });
          return false;
        }
        recheck.push(c.id);
        c.updatedIn = version;
        return true;
      });
    }
    profile.events = (profile.events ?? []).filter((e) => {
      if (!e.sources.some((s) => del.has(s))) return true;
      e.sources = e.sources.filter((s) => !del.has(s));
      citationsDropped++;
      if (e.sources.length) return true;
      diff.eventsRemoved!.push({ title: e.title, when: eventWhen(e), reason: "Its only source, a teammate note, was deleted.", ...(e.confidential ? { restricted: deletedIds } : {}) });
      return false;
    });
    const before = profile.summary.sources.length;
    profile.summary.sources = profile.summary.sources.filter((s) => !del.has(s));
    citationsDropped += before - profile.summary.sources.length;
  }
  let retracted = "";
  if (recheck.length) {
    const gone = await q(`SELECT id, author_name, text FROM insights WHERE id = ANY($1)`, [deletedIds]);
    retracted = `## RETRACTED NOTES (deleted by their authors; never cite them, and drop anything only they supported)\n${gone
      .map((n) => `- ${n.author_name} deleted: "${n.text}"`)
      .join("\n")}`;
    notes.push(
      `A teammate note was deleted. Claims ${recheck.map((id) => `[${id}]`).join(", ")} partly relied on it. Re-check them: rewrite or remove anything that only the deleted note supported, including any mention of it.`,
    );
  }

  // ---- LLM patch over only the new evidence.
  let model: string | null = null;
  let tokensIn = 0;
  let tokensOut = 0;
  let changeSummary = "";
  if (llmChanges.length || recheck.length) {
    const evidence = llmChanges.length
      ? await buildEvidence(contact, { emailIds, transcriptIds, insightIds })
      : { text: "", refs: new Set<string>() };
    const evidenceText = [evidence.text, retracted].filter(Boolean).join("\n\n");
    if (evidence.refs.size || recheck.length) {
      const { system, user } = patchPrompt(contact, today(), renderProfileForPatch(profile), evidenceText, notes);
      await extendLock(contact.id, token);
      const result = await completeJson(system, user, (v) => LlmPatchSchema.parse(v), { maxTokens: 3500 });
      model = result.model;
      tokensIn = result.tokensIn;
      tokensOut = result.tokensOut;
      changeSummary = cleanText(result.value.changeSummary);
      const valid = await validRefs(contact.id);
      const unverified = await unverifiedContactLines(contact);

      for (const rawOp of result.value.ops) {
        const parsed = LlmOpSchema.safeParse(rawOp);
        if (!parsed.success) continue;
        const op = parsed.data;
        if (op.op === "add") {
          const claim = toClaim(op.claim, valid, op.section, `c${profile.nextId}`, version, unverified);
          if (!claim) continue;
          const dupe = profile.sections[op.section].some((c) => c.text.toLowerCase() === claim.text.toLowerCase());
          if (dupe) continue;
          profile.sections[op.section].push(claim);
          profile.nextId++;
          diff.added.push({ section: op.section, text: claim.text, ...restrictedOf(claim) });
        } else if (op.op === "update") {
          const hit = findClaim(profile, op.id);
          if (!hit) continue;
          const before = profile.sections[hit.section][hit.index];
          const next = toClaim(
            { ...op.claim, sources: op.claim.sources.length ? op.claim.sources : before.sources },
            valid,
            hit.section,
            before.id,
            version,
            unverified,
          );
          if (!next) continue;
          if (!next.sources.length) next.sources = before.sources;
          // A claim rewritten because of a new teammate note must cite that note,
          // so deleting the note later re-checks the claim.
          const newNotes = [...evidence.refs].filter((r) => insightIds.includes(r));
          if (next.text !== before.text && newNotes.length && !next.sources.some((s) => evidence.refs.has(s)))
            next.sources = [...next.sources, ...newNotes];
          if (next.text === before.text && next.sources.join() === before.sources.join()) continue;
          profile.sections[hit.section][hit.index] = next;
          diff.updated.push({ section: hit.section, before: before.text, after: next.text, ...restrictedOf(before, next) });
        } else if (op.op === "add_event") {
          const ev = toEvent(op.event, valid, `e${profile.nextId}`, version);
          if (!ev) continue;
          profile.events ??= [];
          if (profile.events.some((x) => x.start === ev.start && x.title.toLowerCase() === ev.title.toLowerCase())) continue;
          profile.events.push(ev);
          profile.nextId++;
          diff.eventsAdded!.push({ title: ev.title, when: eventWhen(ev), ...eventRestricted(ev) });
        } else if (op.op === "remove_event") {
          const i = (profile.events ?? []).findIndex((x) => x.id === op.id);
          if (i === -1) continue;
          const [gone] = profile.events!.splice(i, 1);
          diff.eventsRemoved!.push({ title: gone.title, when: eventWhen(gone), reason: cleanText(op.reason) || "No longer accurate.", ...eventRestricted(gone) });
        } else if (op.op === "remove") {
          const hit = findClaim(profile, op.id);
          if (!hit) continue;
          const [gone] = profile.sections[hit.section].splice(hit.index, 1);
          diff.removed.push({ section: hit.section, text: gone.text, reason: cleanText(op.reason) || "No longer accurate.", ...restrictedOf(gone) });
        }
      }
      const s = result.value.summary;
      if (s && cleanText(s.text) && cleanText(s.text) !== profile.summary.text) {
        const sources = s.sources.filter((x) => valid.has(x));
        profile.summary = { text: cleanText(s.text), sources: sources.length ? sources : profile.summary.sources, updatedIn: version };
        diff.summaryChanged = true;
      }
    }
  }

  for (const s of skipped) await markChanges([s.id], "skipped", s.detail, null);

  const processed = [...llmChanges, ...ruleChanges];
  if (!processed.length) return;

  if (diffSize(diff) === 0 && citationsDropped > 0 && !changeSummary) {
    changeSummary = "Removed citations to a deleted teammate note; the claims they backed are still supported elsewhere.";
  }
  if (diffSize(diff) === 0 && citationsDropped === 0) {
    await markChanges(
      processed.map((c) => c.id),
      "done",
      "Reviewed. Nothing in it changes the profile.",
      null,
    );
    if (tokensIn || tokensOut) {
      // Still record the spend so cost reporting stays honest.
      await q(
        `INSERT INTO profile_versions (contact_id, version, data, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms)
         VALUES ($1, $2, NULL, $3, NULL, $4, 'noop', $5, $6, $7, $8)`,
        [
          contact.id,
          row.version,
          "Reviewed new activity. No profile changes needed.",
          JSON.stringify(processed.map((c) => ({ id: c.id, kind: c.kind, label: c.label }))),
          tokensIn,
          tokensOut,
          model,
          Date.now() - started,
        ],
      );
    }
    return;
  }

  const summary =
    changeSummary ||
    [
      diff.added.length && `${diff.added.length} added`,
      diff.updated.length && `${diff.updated.length} updated`,
      diff.removed.length && `${diff.removed.length} removed`,
    ]
      .filter(Boolean)
      .join(", ");

  await saveVersion({
    contactId: contact.id,
    token,
    profile,
    version,
    summary,
    diff,
    changes: processed,
    mode: model ? "update" : "rules",
    model,
    tokensIn,
    tokensOut,
    durationMs: Date.now() - started,
  });
  await markChanges(
    processed.map((c) => c.id),
    "done",
    null,
    version,
  );
}

/* ------------------------------------------------------------------ */
/* Worker entry point                                                  */
/* ------------------------------------------------------------------ */

const running = new Set<string>();

/**
 * Processes everything queued for a contact. Coalesces bursts into one
 * model call, never overwrites a good profile on failure, and is safe to call
 * from many requests at once (only the lock holder does work).
 */
export async function processContact(contactId: string, opts: { debounceMs?: number } = {}) {
  if (running.has(contactId)) return;
  running.add(contactId);
  const token = randomUUID();
  try {
    if (!(await acquireLock(contactId, token))) return;
    // Model calls can be slow and are retried; keep the lock alive while we work
    // so no one else starts the same build. If this process dies, it still expires.
    const heartbeat = setInterval(() => void extendLock(contactId, token).catch(() => {}), 30_000);
    try {
      await sleep(opts.debounceMs ?? 1200);
      const contact = await getContact(contactId);
      if (!contact) return;
      for (let round = 0; round < 4; round++) {
        await q(`UPDATE changes SET status = 'pending' WHERE contact_id = $1 AND status = 'processing'`, [contactId]);
        const row = await q1(`SELECT version, data FROM profiles WHERE contact_id = $1`, [contactId]);
        if (!row) return;
        if (!llmConfigured()) {
          // Leave the queue untouched so it runs as soon as a key is configured.
          const onlyDeletes = await q1(
            `SELECT bool_and(kind = 'note_deleted') AS ok FROM changes WHERE contact_id = $1 AND status = 'pending'`,
            [contactId],
          );
          if (!row.data || !onlyDeletes?.ok) break;
        }
        const changes = await q(
          `UPDATE changes SET status = 'processing' WHERE contact_id = $1 AND status = 'pending' RETURNING *`,
          [contactId],
        );
        changes.sort((a, b) => a.id - b.id);
        const needsBuild = !row.data || changes.some((c) => c.kind === "rebuild");
        if (!needsBuild && !changes.length) break;
        try {
          if (needsBuild) await fullBuild(contact, token, row.version, changes);
          else await incrementalUpdate(contact, token, row, changes);
        } catch (err) {
          if (err instanceof LockLost) throw err;
          const message = (err as Error).message || "Unknown error";
          await markChanges(
            changes.map((c) => c.id),
            "failed",
            message,
            null,
          );
          throw err;
        }
        await extendLock(contactId, token);
      }
    } finally {
      clearInterval(heartbeat);
      await releaseLock(contactId, token);
    }
  } catch (err) {
    if (err instanceof LockLost) {
      // Leave the queue as it is: the new lock holder picks it up.
      console.warn(`[agent] ${contactId}: ${err.message}`);
      return;
    }
    const message = (err as Error).message || "Unknown error";
    console.error(`[agent] ${contactId}: ${message}`);
    await q(`UPDATE profiles SET last_error = $2, last_error_at = now() WHERE contact_id = $1`, [contactId, message]);
  } finally {
    running.delete(contactId);
  }
}

export async function retryFailed(contactId: string) {
  await q(`UPDATE changes SET status = 'pending', detail = NULL WHERE contact_id = $1 AND status = 'failed'`, [
    contactId,
  ]);
  await q(`UPDATE profiles SET last_error = NULL, last_error_at = NULL WHERE contact_id = $1`, [contactId]);
}
