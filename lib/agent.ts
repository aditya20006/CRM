import { randomUUID } from "node:crypto";
import { q, q1, type Row } from "./db";
import { PRIVATE_REASON, awayTitle, cleanText } from "./text";
import { buildEvidence, getContact, unverifiedContactLines, validRefs, type Contact } from "./evidence";
import { getVisibleContext, TEAM } from "./visibility";
import { stripVerbatim, TEAM_RULES } from "./shared";
import { completeJson, llmConfigured, llmContext } from "./llm";
import { keywords } from "./highlight";
import { assemblePrompt, fullBuildPrompt, patchPrompt } from "./prompts";
import { assemblyInput, newFacts, renderFact } from "./facts";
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
  type Fact,
  type Profile,
  type SectionKey,
  type VersionDiff,
} from "./types";

const LOCK_SECONDS = 240;
/**
 * "direct" (default): one prompt per profile over the teammate's visible sources (the deployed path).
 * "facts": profiles assembled from cached per-source facts and cohort digests (lib/facts.ts).
 */
export const PIPELINE = () => (process.env.PROFILE_PIPELINE === "facts" ? "facts" : "direct");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Locking: one writer per contact, safe across serverless instances.  */
/* ------------------------------------------------------------------ */

/** One profile = one (contact, viewer) pair. */
export interface Pair {
  contactId: string;
  viewerId: string;
}
const pairKey = (p: Pair) => `${p.contactId}:${p.viewerId}`;

async function acquireLock(p: Pair, token: string) {
  return q1(
    `UPDATE viewer_profiles SET lock_token = $3, lock_until = now() + ($4 || ' seconds')::interval
     WHERE contact_id = $1 AND viewer_id = $2 AND (lock_until IS NULL OR lock_until < now())
     RETURNING contact_id`,
    [p.contactId, p.viewerId, token, String(LOCK_SECONDS)],
  );
}

async function extendLock(p: Pair, token: string) {
  await q(
    `UPDATE viewer_profiles SET lock_until = now() + ($4 || ' seconds')::interval
     WHERE contact_id = $1 AND viewer_id = $2 AND lock_token = $3`,
    [p.contactId, p.viewerId, token, String(LOCK_SECONDS)],
  );
}

/** Another worker took over this contact (our lock expired). Not a failure: it finishes the job. */
class LockLost extends Error {}

async function releaseLock(p: Pair, token: string) {
  await q(
    `UPDATE viewer_profiles SET lock_token = NULL, lock_until = NULL WHERE contact_id = $1 AND viewer_id = $2 AND lock_token = $3`,
    [p.contactId, p.viewerId, token],
  );
}

/* ------------------------------------------------------------------ */
/* Change queue                                                        */
/* ------------------------------------------------------------------ */

/** Queues work for exactly the teammates who can see it (callers decide who, via lib/visibility). */
export async function enqueueChange(
  targets: Pair[],
  kind: string,
  refId: string | null,
  label: string,
  payload: Record<string, unknown> = {},
) {
  // Everything that reaches anyone also reaches the shared team profile of that contact.
  const all = [...targets];
  for (const contactId of new Set(targets.map((t) => t.contactId)))
    if (TEAM_LABEL[kind] && !all.some((t) => t.contactId === contactId && t.viewerId === TEAM)) all.push({ contactId, viewerId: TEAM });
  for (const t of all)
    await q(
      `INSERT INTO viewer_changes (contact_id, viewer_id, kind, ref_id, label, payload) VALUES ($1, $2, $3, $4, $5, $6)`,
      // The team profile's queue never carries a subject or a sender: only what kind of thing arrived.
      [t.contactId, t.viewerId, kind, refId, t.viewerId === TEAM ? TEAM_LABEL[kind] ?? "New activity" : label, JSON.stringify(payload)],
    );
}

const TEAM_LABEL: Record<string, string> = {
  email_added: "New email",
  transcript_added: "New meeting transcript",
  note_added: "A teammate added a note",
  note_updated: "A teammate edited a note",
  note_deleted: "A teammate deleted a note",
};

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
  // Provenance gate: a claim must cite at least one source this viewer can see.
  if (!sources.length) return null;
  // Speaker gate: "the contact said it" needs at least one source that is not
  // an unverified transcript line; otherwise it is shown as unconfirmed.
  const onlyUnverified = sources.length > 0 && sources.every((s) => unverified.has(s));
  const text = cleanText(c.text);
  if (text.length < 3) return null;
  const label = cleanText(c.label ?? "").replace(/[.:;]+$/, "");
  return {
    id,
    // A headline is short by definition; anything long is a sentence and is dropped.
    label: label && label.split(/\s+/).length <= 7 && label.length <= 48 ? label : null,
    text,
    sources,
    basis: c.basis,
    confidence: c.basis === "contact" && onlyUnverified ? "low" : c.confidence,
    asOf: c.asOf && /^\d{4}-\d{2}-\d{2}/.test(c.asOf) ? c.asOf.slice(0, 10) : null,
    person: section === "relationships" ? (c.person ?? null) : null,
    updatedIn: version,
    urgency: c.urgency,
  };
}

/** With `focus`, claims outside it are shown as one short line (id, section, headline): enough to avoid duplicates. */
function renderProfileForPatch(p: Profile, focus?: Set<string>) {
  const lines = [`SUMMARY: ${p.summary.text} (sources: ${p.summary.sources.join(", ") || "none"})`];
  for (const key of SECTION_KEYS) {
    lines.push(`## ${key}`);
    if (!p.sections[key].length) lines.push("(empty)");
    for (const c of p.sections[key]) {
      if (focus && !focus.has(c.id)) {
        lines.push(`[${c.id}] ${c.person ? `${c.person}: ` : ""}${c.label ?? c.text.split(/\s+/).slice(0, 12).join(" ")}`);
        continue;
      }
      lines.push(
        `[${c.id}] ${c.label ? `<${c.label}> ` : ""}${c.person ? `${c.person}: ` : ""}${c.text} (basis=${c.basis}; asOf=${c.asOf ?? "?"}; urgency=${c.urgency ?? "normal"}; sources: ${c.sources.join(", ") || "none"})`,
      );
    }
  }
  lines.push("## events");
  if (!p.events?.length) lines.push("(none)");
  for (const e of p.events ?? []) {
    lines.push(
      `[${e.id}] ${e.kind} "${e.title}" ${eventWhen(e)} (sources: ${e.sources.join(", ")})`,
    );
  }
  return lines.join("\n");
}

/**
 * Existing claims that share topics with the new evidence. The model must give each a verdict,
 * so an ended role or an answered question isn't left standing next to the new fact.
 */
function claimsToCheck(p: Profile, contact: { name: string; company: string }, evidenceText: string) {
  const skip = keywords(`${contact.name} ${contact.company}`);
  const ev = keywords(evidenceText);
  const scored: { id: string; line: string; score: number }[] = [];
  for (const key of SECTION_KEYS)
    for (const c of p.sections[key]) {
      const score = [...keywords(c.text)].filter((w) => !skip.has(w) && ev.has(w)).length;
      if (score >= 2)
        scored.push({
          id: c.id,
          line:
            key === "openQuestions"
              ? `[${c.id}] OPEN QUESTION (does the new evidence answer it? then "outdated"): ${c.text}`
              : `[${c.id}] (${key}) ${c.text}`,
          score,
        });
    }
  // Open questions are always checked (an answered question is easy to miss); other claims by overlap, top 20.
  const open = scored.filter((c) => c.line.includes("OPEN QUESTION"));
  const rest = scored.filter((c) => !c.line.includes("OPEN QUESTION")).sort((a, b) => b.score - a.score).slice(0, 20);
  return [...open, ...rest];
}

/** Two claims say the same thing: most key words shared (Jaccard), or the shorter one mostly inside the longer. */
function sameClaim(a: string, b: string) {
  const A = keywords(a);
  const B = keywords(b);
  const inter = [...A].filter((w) => B.has(w)).length;
  const jaccard = inter / Math.max(1, new Set([...A, ...B]).size);
  return jaccard >= 0.5 || (inter >= 6 && inter / Math.max(1, Math.min(A.size, B.size)) >= 0.55);
}

/** A fact repeats a claim: the same point, no number or date the claim lacks, no sign that something changed. */
const CHANGE_WORDS = /\b(no longer|not|never|instead|replac\w*|mov\w*|switch\w*|chang\w*|ended|end|stepp\w*|cancel\w*|postpon\w*|delay\w*|resched\w*|now|new|former\w*|left|join\w*|promot\w*|hired|interim|acting|until)\b/gi;
function nearDuplicate(claim: string, fact: string) {
  if (!sameClaim(claim, fact)) return false;
  const nums = (t: string) => new Set(t.toLowerCase().match(/\$?\d[\d,.]*[km%]?/g) ?? []);
  const cn = nums(claim);
  if ([...nums(fact)].some((n) => !cn.has(n))) return false;
  const words = (t: string) => new Set((t.match(CHANGE_WORDS) ?? []).map((w) => w.toLowerCase()));
  const cw = words(claim);
  return [...words(fact)].every((w) => cw.has(w));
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
  return { id, title, start, end, time: e.time?.trim() || null, detail, kind: e.kind, sources, updatedIn: version };
}

export const eventWhen = (e: { start: string; end: string | null; time: string | null }) =>
  `${e.start}${e.end ? ` to ${e.end}` : ""}${e.time ? ` ${e.time}` : ""}`;

/**
 * Last line of defence before anything is stored: every claim, event and
 * summary citation must be in this viewer's visible set. Anything else is dropped.
 */
function enforceProvenance(profile: Profile, valid: Set<string>) {
  for (const key of SECTION_KEYS) {
    profile.sections[key] = profile.sections[key]
      .map((c) => ({ ...c, sources: c.sources.filter((s) => valid.has(s)) }))
      .filter((c) => c.sources.length > 0);
  }
  profile.events = (profile.events ?? [])
    .map((e) => ({ ...e, sources: e.sources.filter((s) => valid.has(s)) }))
    .filter((e) => e.sources.length > 0);
  profile.summary.sources = profile.summary.sources.filter((s) => valid.has(s));
  if (!profile.summary.sources.length) profile.summary.text = "";
  return profile;
}


async function saveVersion(args: {
  pair: Pair;
  token: string;
  profile: Profile;
  version: number;
  sourceHash: string;
  summary: string;
  diff: VersionDiff | null;
  changes: Row[];
  mode: "build" | "update" | "rules";
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  /** Empty-state saves write no History entry. */
  history?: boolean;
}) {
  const { contactId, viewerId } = args.pair;
  // Re-validate against what this viewer can see right now, after generation.
  enforceProvenance(args.profile, await validRefs(contactId, viewerId));
  // The shared team profile may state facts from anyone's sources, never their wording.
  if (viewerId === TEAM) await stripVerbatim(contactId, args.profile, args.diff, (s) => (args.summary = s(args.summary)));
  const updated = await q1(
    `UPDATE viewer_profiles SET data = $3, version = $4, source_hash = $5, updated_at = now(), last_error = NULL, last_error_at = NULL
     WHERE contact_id = $1 AND viewer_id = $2 AND lock_token = $6 RETURNING version`,
    [contactId, viewerId, JSON.stringify(args.profile), args.version, args.sourceHash, args.token],
  );
  if (!updated) throw new LockLost("Another worker took over this profile.");
  if (args.history === false) return;
  await q(
    `INSERT INTO viewer_profile_versions (contact_id, viewer_id, version, data, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      contactId,
      viewerId,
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
  await q(`UPDATE viewer_changes SET status = $2, detail = $3, version = $4, processed_at = now() WHERE id = ANY($1)`, [
    ids,
    status,
    detail,
    version,
  ]);
}

/* ------------------------------------------------------------------ */
/* Full build: one LLM call over what THIS viewer can see.             */
/* ------------------------------------------------------------------ */

/** Some models nest the "events" list inside "sections"; move it to the top level instead of losing it. */
function liftEvents(v: unknown): unknown {
  if (!v || typeof v !== "object") return v;
  const o = v as { events?: unknown; sections?: Record<string, unknown> };
  const nested = o.sections?.events;
  if (!Array.isArray(nested)) return v;
  const { events: _, ...sections } = o.sections!;
  const top = Array.isArray(o.events) ? o.events : [];
  return { ...o, sections, events: [...top, ...nested] };
}

async function fullBuild(contact: Contact, pair: Pair, token: string, currentVersion: number, changes: Row[]) {
  const started = Date.now();
  let evidence: { refs: Set<string>; visible: { hash: string } };
  let prompt: { system: string; user: string };
  let built: string;
  let digests: string[] = [];
  if (PIPELINE() === "facts") {
    // Facts of the sources this viewer can see, filtered before anything is merged.
    const input = await assemblyInput(contact, pair.viewerId, today());
    evidence = input;
    digests = input.digests;
    prompt = assemblePrompt(contact, today(), input.text);
    const v = input.visible;
    built = `Built from ${pair.viewerId === TEAM ? "the team's" : "your"} ${v.emailIds.length} emails, ${v.transcriptIds.length} meetings and ${v.insightIds.length} notes (${input.facts} facts${digests.length ? `, ${digests.length} digest${digests.length > 1 ? "s" : ""}` : ""}).`;
  } else {
    const pack = await buildEvidence(contact, pair.viewerId);
    evidence = pack;
    prompt = fullBuildPrompt(contact, today(), pack.text);
    const { emails, transcriptLines, notes, skippedEmails } = pack.counts;
    built = `Built from ${pair.viewerId === TEAM ? "the team's" : "your"} ${emails} emails, ${transcriptLines} transcript lines and ${notes} notes${
      skippedEmails ? ` (${skippedEmails} automated emails filtered out)` : ""
    }.`;
  }
  const { user } = prompt;
  const system = pair.viewerId === TEAM ? prompt.system + TEAM_RULES : prompt.system;
  await extendLock(pair, token);
  const result = await llmContext.run({ ...pair, purpose: "assemble", digests }, () =>
    completeJson(system, user, (v) => LlmFullSchema.parse(liftEvents(v)), { maxTokens: 10000, purpose: "assemble" }),
  );
  const version = currentVersion + 1;
  const profile = emptyProfile();
  const unverified = await unverifiedContactLines(contact);
  for (const key of SECTION_KEYS) {
    for (const raw of result.value.sections[key] ?? []) {
      const claim = toClaim(raw, evidence.refs, key, `c${profile.nextId}`, version, unverified);
      if (claim && !profile.sections[key].some((c) => c.text.toLowerCase() === claim.text.toLowerCase())) {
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
  const summary = built;
  await saveVersion({
    pair,
    token,
    profile,
    version,
    sourceHash: evidence.visible.hash,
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
/* Incremental update: this viewer's own profile + their new evidence. */
/* ------------------------------------------------------------------ */

async function incrementalUpdate(contact: Contact, pair: Pair, token: string, row: Row, changes: Row[]) {
  const started = Date.now();
  const current = row.data as Profile;
  const version = row.version + 1;
  const profile: Profile = structuredClone(current);
  const diff = emptyDiff();
  const visible = await getVisibleContext(pair.viewerId, pair.contactId);

  const emailIds: string[] = [];
  const transcriptIds: string[] = [];
  const insightIds: string[] = [];
  const deleted: { id: string; text: string }[] = [];
  const skipped: { id: number; detail: string }[] = [];
  const llmChanges: Row[] = [];
  const ruleChanges: Row[] = [];
  const notes: string[] = [];
  /** Notes that edit or correct something: always read by the model, never merged by rule. */
  const forced = new Set<string>();

  for (const ch of changes) {
    if (ch.kind === "email_added") {
      const e = await q1(`SELECT noise FROM emails WHERE id = $1`, [ch.ref_id]);
      if (!e || !visible.emailIds.includes(ch.ref_id)) skipped.push({ id: ch.id, detail: "Not in your mailbox." });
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
      if (!visible.transcriptIds.includes(ch.ref_id)) skipped.push({ id: ch.id, detail: "You did not attend." });
      else {
        transcriptIds.push(ch.ref_id);
        llmChanges.push(ch);
      }
    } else if (ch.kind === "note_added" || ch.kind === "note_updated") {
      const n = await q1(`SELECT target_claim_id, text FROM insights WHERE id = $1 AND deleted_at IS NULL`, [ch.ref_id]);
      if (!n || !visible.insightIds.includes(ch.ref_id)) {
        skipped.push({ id: ch.id, detail: "Note is not visible to you." });
        continue;
      }
      insightIds.push(ch.ref_id);
      llmChanges.push(ch);
      if (ch.kind === "note_updated" || n.target_claim_id) forced.add(ch.ref_id);
      if (ch.kind === "note_updated") {
        const citing = SECTION_KEYS.flatMap((k) => profile.sections[k]).filter((c) => c.sources.includes(ch.ref_id));
        if (citing.length)
          notes.push(
            `Note ${ch.ref_id} was edited. Claims that cited it: ${citing.map((c) => `[${c.id}]`).join(", ")}. Re-check them against the new text.`,
          );
      }
      if (n.target_claim_id && pair.viewerId === TEAM) {
        // The claim id belongs to the author's own profile; here the same id is a different claim.
        notes.push(
          `${ch.ref_id} corrects a statement in its author's own profile, not a numbered claim here. Update or remove only the claims below that it clearly contradicts; if none, leave the existing claims as they are.`,
        );
      } else if (n.target_claim_id) {
        const hit = findClaim(profile, n.target_claim_id);
        if (hit)
          notes.push(
            `${ch.ref_id} is a correction of claim [${n.target_claim_id}] ("${profile.sections[hit.section][hit.index].text}"). Apply it to that claim (update or remove), and fix any other claim it contradicts.`,
          );
      }
    } else if (ch.kind === "note_deleted") {
      deleted.push({ id: ch.ref_id, text: String(ch.payload?.text ?? "") });
      ruleChanges.push(ch);
    }
  }

  // ---- Deterministic: drop citations to deleted notes; drop claims left unsupported.
  let citationsDropped = 0;
  const recheck: string[] = [];
  if (deleted.length) {
    const del = new Set(deleted.map((d) => d.id));
    for (const key of SECTION_KEYS) {
      profile.sections[key] = profile.sections[key].filter((c) => {
        if (!c.sources.some((s) => del.has(s))) return true;
        c.sources = c.sources.filter((s) => !del.has(s));
        citationsDropped++;
        if (c.sources.length === 0) {
          // The note is purged: History records that something was removed, never what it said.
          diff.removed.push({ section: key, text: "A statement based only on the deleted note", reason: "Its only source, your note, was deleted." });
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
      diff.eventsRemoved!.push({ title: "An entry based only on the deleted note", when: "", reason: "Its only source, your note, was deleted." });
      return false;
    });
    const before = profile.summary.sources.length;
    profile.summary.sources = profile.summary.sources.filter((s) => !del.has(s));
    citationsDropped += before - profile.summary.sources.length;
    if (before && !profile.summary.sources.length) recheck.push("summary");
  }
  let retracted = "";
  if (recheck.length) {
    retracted = `## RETRACTED NOTES (you deleted these; never cite or mention them, and drop anything only they supported)\n${deleted
      .map((n) => `- "${n.text}"`)
      .join("\n")}`;
    notes.push(
      `A note was deleted. ${recheck.filter((id) => id !== "summary").map((id) => `[${id}]`).join(", ") || "The summary"} partly relied on it. Re-check: rewrite or remove anything that only the deleted note supported, including any mention of it${recheck.includes("summary") ? ", and return a new summary" : ""}.`,
    );
  }

  // ---- LLM patch over only this viewer's new evidence, against their own profile.
  let model: string | null = null;
  let tokensIn = 0;
  let tokensOut = 0;
  let changeSummary = "";
  let sourcesLinked = 0;
  if (llmChanges.length || recheck.length) {
    let evidence: { text: string; refs: Set<string> } = { text: "", refs: new Set<string>() };
    if (llmChanges.length && PIPELINE() === "facts") {
      // Facts of the new sources (extracted once, shared by everyone who can see them).
      const nf = await newFacts(contact, pair.viewerId, [...emailIds, ...transcriptIds, ...insightIds], today());
      // A fact that only repeats an existing claim or event just adds its source: no model call.
      const remaining: Fact[] = [];
      for (const f of nf.facts) {
        if (forced.has(f.sourceId)) {
          remaining.push(f);
          continue;
        }
        if (f.event) {
          const fe = f.event;
          const twin = (profile.events ?? []).find((e) => e.start === fe.start && sameClaim(e.title, fe.title));
          if (!twin) {
            remaining.push(f);
            continue;
          }
          const add = f.refs.filter((r) => !twin.sources.includes(r));
          twin.sources.push(...add);
          sourcesLinked += add.length;
          continue;
        }
        const twin = SECTION_KEYS.flatMap((k) => profile.sections[k]).find((c) => nearDuplicate(c.text, f.text));
        if (!twin) {
          remaining.push(f);
          continue;
        }
        const add = f.refs.filter((r) => !twin.sources.includes(r));
        twin.sources.push(...add);
        if ((f.asOf ?? "") > (twin.asOf ?? "")) twin.asOf = f.asOf;
        sourcesLinked += add.length;
      }
      evidence = { text: remaining.map(renderFact).join("\n"), refs: new Set(remaining.flatMap((f) => f.refs)) };
    } else if (llmChanges.length) {
      evidence = await buildEvidence(contact, pair.viewerId, { emailIds, transcriptIds, insightIds });
    }
    const evidenceText = [evidence.text, retracted].filter(Boolean).join("\n\n");
    if (evidence.refs.size || recheck.length) {
      const toCheck = llmChanges.length ? claimsToCheck(profile, contact, evidence.text) : [];
      const focus = PIPELINE() === "facts" ? new Set(toCheck.map((c) => c.id)) : undefined;
      const pp = patchPrompt(contact, today(), renderProfileForPatch(profile, focus), evidenceText, notes, toCheck.map((c) => c.line));
      const { user } = pp;
      const system = pair.viewerId === TEAM ? pp.system + TEAM_RULES : pp.system;
      await extendLock(pair, token);
      const result = await llmContext.run({ ...pair, purpose: "patch" }, () =>
        completeJson(system, user, (v) => LlmPatchSchema.parse(v), { maxTokens: 6000, purpose: "patch" }),
      );
      model = result.model;
      tokensIn = result.tokensIn;
      tokensOut = result.tokensOut;
      // A re-check after a note was deleted gets a fixed note: the model's own wording could describe the note.
      changeSummary = llmChanges.length ? cleanText(result.value.changeSummary) : "Re-checked the profile after you deleted a note.";
      const touched = new Set<string>();
      const valid = await validRefs(contact.id, pair.viewerId);
      const unverified = await unverifiedContactLines(contact);
      const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

      for (const rawOp of result.value.ops) {
        const parsed = LlmOpSchema.safeParse(rawOp);
        if (!parsed.success) continue;
        const op = parsed.data;
        if (op.op === "add") {
          const claim = toClaim(op.claim, valid, op.section, `c${profile.nextId}`, version, unverified);
          if (!claim) continue;
          const dupe = SECTION_KEYS.some((k) => profile.sections[k].some((c) => norm(c.text) === norm(claim.text)));
          if (dupe) continue;
          // The same claim reworded: update the existing one instead of adding a second.
          const twin = profile.sections[op.section].findIndex((c) => sameClaim(c.text, claim.text));
          if (twin !== -1) {
            const before = profile.sections[op.section][twin];
            const merged = { ...claim, id: before.id, sources: [...new Set([...before.sources, ...claim.sources])] };
            profile.sections[op.section][twin] = merged;
            touched.add(before.id);
            diff.updated.push({ section: op.section, before: before.text, after: merged.text });
            continue;
          }
          profile.sections[op.section].push(claim);
          profile.nextId++;
          diff.added.push({ section: op.section, text: claim.text });
        } else if (op.op === "update") {
          const hit = findClaim(profile, op.id);
          if (!hit) continue;
          const before = profile.sections[hit.section][hit.index];
          const next = toClaim(
            { ...op.claim, label: op.claim.label ?? before.label, sources: op.claim.sources.length ? op.claim.sources : before.sources },
            valid,
            hit.section,
            before.id,
            version,
            unverified,
          );
          if (!next) continue;
          // A claim rewritten because of a new note must cite that note,
          // so deleting the note later re-checks the claim.
          const newNotes = [...evidence.refs].filter((r) => insightIds.includes(r));
          if (next.text !== before.text && newNotes.length && !next.sources.some((s) => evidence.refs.has(s)))
            next.sources = [...next.sources, ...newNotes];
          touched.add(before.id);
          if (next.text === before.text && next.sources.join() === before.sources.join()) continue;
          profile.sections[hit.section][hit.index] = next;
          diff.updated.push({ section: hit.section, before: before.text, after: next.text });
        } else if (op.op === "add_event") {
          const ev = toEvent(op.event, valid, `e${profile.nextId}`, version);
          if (!ev) continue;
          profile.events ??= [];
          if (profile.events.some((x) => x.start === ev.start && x.title.toLowerCase() === ev.title.toLowerCase())) continue;
          profile.events.push(ev);
          profile.nextId++;
          diff.eventsAdded!.push({ title: ev.title, when: eventWhen(ev) });
        } else if (op.op === "remove_event") {
          const i = (profile.events ?? []).findIndex((x) => x.id === op.id);
          if (i === -1) continue;
          const [gone] = profile.events!.splice(i, 1);
          diff.eventsRemoved!.push({ title: gone.title, when: eventWhen(gone), reason: cleanText(op.reason) || "No longer accurate." });
        } else if (op.op === "remove") {
          const hit = findClaim(profile, op.id);
          if (!hit) continue;
          touched.add(op.id);
          const [gone] = profile.sections[hit.section].splice(hit.index, 1);
          diff.removed.push({ section: hit.section, text: gone.text, reason: cleanText(op.reason) || "No longer accurate." });
        }
      }
      // A claim the model judged outdated but did not rewrite is removed rather than left standing.
      const asked = new Set(toCheck.map((c) => c.id));
      if (toCheck.length)
        console.info(
          `[agent] ${pair.viewerId}/${contact.id} checklist: ${toCheck.map((c) => {
            const r = result.value.review.find((x) => x.id === c.id);
            return `${c.id}=${touched.has(c.id) ? "rewritten" : r?.verdict ?? "no verdict"}`;
          }).join(" ")}`,
        );
      for (const r of result.value.review) {
        if (!asked.has(r.id) || touched.has(r.id) || !/outdated|stale|ended|no longer|false/i.test(r.verdict)) continue;
        const hit = findClaim(profile, r.id);
        if (!hit) continue;
        const [gone] = profile.sections[hit.section].splice(hit.index, 1);
        diff.removed.push({ section: hit.section, text: gone.text, reason: "Outdated by the new evidence." });
      }
      const s = result.value.summary;
      if (s && cleanText(s.text) && cleanText(s.text) !== profile.summary.text) {
        const sources = s.sources.filter((x) => valid.has(x));
        if (sources.length) {
          profile.summary = { text: cleanText(s.text), sources, updatedIn: version };
          diff.summaryChanged = true;
        }
      }
    }
  }

  for (const s of skipped) await markChanges([s.id], "skipped", s.detail, null);
  // The deleted note's text was only kept to re-check claims; purge it now.
  if (deleted.length)
    await q(`UPDATE viewer_changes SET payload = '{}'::jsonb WHERE id = ANY($1)`, [
      changes.filter((c) => c.kind === "note_deleted").map((c) => c.id),
    ]);

  const processed = [...llmChanges, ...ruleChanges];
  if (!processed.length) {
    // Nothing this viewer can see changed; keep the cache key current.
    await q(`UPDATE viewer_profiles SET source_hash = $3 WHERE contact_id = $1 AND viewer_id = $2`, [
      pair.contactId,
      pair.viewerId,
      visible.hash,
    ]);
    return;
  }

  if (diffSize(diff) === 0 && sourcesLinked > 0 && !changeSummary) {
    changeSummary = `Linked ${sourcesLinked} new source${sourcesLinked > 1 ? "s" : ""} to points already in the profile.`;
  }
  if (diffSize(diff) === 0 && citationsDropped > 0 && !changeSummary) {
    changeSummary = "Removed citations to your deleted note; the claims they backed are still supported elsewhere.";
  }
  if (diffSize(diff) === 0 && citationsDropped === 0 && sourcesLinked === 0) {
    await markChanges(
      processed.map((c) => c.id),
      "done",
      "Reviewed. Nothing in it changes the profile.",
      null,
    );
    await q(`UPDATE viewer_profiles SET source_hash = $3 WHERE contact_id = $1 AND viewer_id = $2`, [
      pair.contactId,
      pair.viewerId,
      visible.hash,
    ]);
    if (tokensIn || tokensOut) {
      // Still record the spend so cost reporting stays honest.
      await q(
        `INSERT INTO viewer_profile_versions (contact_id, viewer_id, version, data, summary, diff, trigger, mode, tokens_in, tokens_out, model, duration_ms)
         VALUES ($1, $2, $3, NULL, $4, NULL, $5, 'noop', $6, $7, $8, $9)`,
        [
          pair.contactId,
          pair.viewerId,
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
    pair,
    token,
    profile,
    version,
    sourceHash: visible.hash,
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
 * Processes everything queued for one (contact, viewer) profile. Bursts are
 * debounced and coalesced into one model call; nothing is regenerated unless
 * this viewer's visible sources changed (cache key = their source hash).
 */
export function processProfile(pair: Pair, opts: { debounceMs?: number } = {}) {
  // Every model call made for this profile is tagged with it (used by the isolation test's stub).
  return llmContext.run({ contactId: pair.contactId, viewerId: pair.viewerId }, () => processProfileNow(pair, opts));
}

async function processProfileNow(pair: Pair, opts: { debounceMs?: number }) {
  const key = pairKey(pair);
  if (running.has(key)) return;
  running.add(key);
  const token = randomUUID();
  const { contactId, viewerId } = pair;
  try {
    if (!(await acquireLock(pair, token))) return;
    const heartbeat = setInterval(() => void extendLock(pair, token).catch(() => {}), 30_000);
    try {
      await sleep(opts.debounceMs ?? 1200);
      const contact = await getContact(contactId);
      if (!contact) return;
      for (let round = 0; round < 4; round++) {
        await q(
          `UPDATE viewer_changes SET status = 'pending' WHERE contact_id = $1 AND viewer_id = $2 AND status = 'processing'`,
          [contactId, viewerId],
        );
        const row = await q1(`SELECT version, data, source_hash FROM viewer_profiles WHERE contact_id = $1 AND viewer_id = $2`, [
          contactId,
          viewerId,
        ]);
        if (!row) return;
        const visible = await getVisibleContext(viewerId, contactId);

        // Empty state: nothing shared with this contact. No model call, no History.
        if (visible.empty) {
          const changes = await q(
            `UPDATE viewer_changes SET status = 'processing' WHERE contact_id = $1 AND viewer_id = $2 AND status = 'pending' RETURNING id`,
            [contactId, viewerId],
          );
          if (!row.data?.empty || row.source_hash !== visible.hash) {
            await saveVersion({
              pair, token, profile: { ...emptyProfile(), empty: true }, version: row.version, sourceHash: visible.hash,
              summary: "", diff: null, changes: [], mode: "rules", model: null, tokensIn: 0, tokensOut: 0, durationMs: 0,
              history: false,
            });
          }
          await markChanges(changes.map((c) => c.id), "done", "You have no shared activity with this contact.", null);
          break;
        }

        if (!llmConfigured()) {
          const onlyDeletes = await q1(
            `SELECT bool_and(kind = 'note_deleted') AS ok FROM viewer_changes WHERE contact_id = $1 AND viewer_id = $2 AND status = 'pending'`,
            [contactId, viewerId],
          );
          if (!row.data || row.data.empty || !onlyDeletes?.ok) break;
        }
        const changes = await q(
          `UPDATE viewer_changes SET status = 'processing' WHERE contact_id = $1 AND viewer_id = $2 AND status = 'pending' RETURNING *`,
          [contactId, viewerId],
        );
        changes.sort((a, b) => a.id - b.id);
        const stale = Boolean(row.data && row.source_hash && row.source_hash !== visible.hash);
        const needsBuild =
          !row.data || row.data.empty || changes.some((c) => c.kind === "rebuild") || (stale && !changes.length);
        if (!needsBuild && !changes.length) break;
        try {
          if (needsBuild) await fullBuild(contact, pair, token, row.version, changes);
          else await incrementalUpdate(contact, pair, token, row, changes);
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
        await extendLock(pair, token);
      }
    } finally {
      clearInterval(heartbeat);
      await releaseLock(pair, token);
    }
  } catch (err) {
    if (err instanceof LockLost) {
      console.warn(`[agent] ${key}: ${err.message}`);
      return;
    }
    const message = (err as Error).message || "Unknown error";
    console.error(`[agent] ${key}: ${message}`);
    await q(`UPDATE viewer_profiles SET last_error = $3, last_error_at = now() WHERE contact_id = $1 AND viewer_id = $2`, [
      contactId,
      viewerId,
      message,
    ]);
  } finally {
    running.delete(key);
  }
}

export async function retryFailed(pair: Pair) {
  await q(
    `UPDATE viewer_changes SET status = 'pending', detail = NULL WHERE contact_id = $1 AND viewer_id = $2 AND status = 'failed'`,
    [pair.contactId, pair.viewerId],
  );
  await q(`UPDATE viewer_profiles SET last_error = NULL, last_error_at = NULL WHERE contact_id = $1 AND viewer_id = $2`, [
    pair.contactId,
    pair.viewerId,
  ]);
}
