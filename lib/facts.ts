/**
 * Fact pipeline. Each source (email, meeting transcript, note) is read ONCE per contact and its
 * facts are cached; a teammate's profile is then assembled from the cached facts of the sources
 * THEY can see. Isolation rules:
 *
 * - An extraction prompt contains exactly one source. It never sees another source or a profile.
 * - Facts carry no access list. Visibility is computed at assembly time with getVisibleContext,
 *   and facts are filtered BEFORE anything is merged or summarized.
 * - A cohort digest covers only sources whose audience (who can see them) is exactly its key,
 *   and is only read for a teammate in that audience whose visible set contains every source.
 */
import { createHash } from "node:crypto";
import { q, q1 } from "./db";
import { renderEvidence, type Contact } from "./evidence";
import { completeJson, llmContext } from "./llm";
import { digestPrompt, extractPrompt } from "./prompts";
import { cleanText } from "./text";
import { LlmDigestSchema, LlmEventSchema, LlmFactSchema, LlmFactsSchema, type Fact } from "./types";
import { audienceKey, getVisibleContext, sourceAudiences, sourceOfRef, type VisibleContext } from "./visibility";

export type SourceKind = "email" | "transcript" | "note";
export interface Source {
  id: string;
  kind: SourceKind;
  /** ISO date of the source (sent, held, or last edited). */
  date: string;
  /** Changes when the content changes (an edited note, a transcript with new lines). */
  version: string;
  /** Short sources are their own fact: no model call. */
  verbatim: string | null;
  basis: string;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const day = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : "");
const g = globalThis as unknown as {
  __factJobs?: Map<string, Promise<void>>;
  __digestMin?: number;
  __digestReads?: { viewerId: string; contactId: string; audience: string; covers: string[] }[];
};
const jobs = (g.__factJobs ??= new Map());

/** A source this short is already fact-sized: it is stored as one fact, verbatim, without a model call. */
const VERBATIM_CHARS = Number(process.env.FACT_VERBATIM_CHARS ?? 400);
/** A cohort gets a digest once its older facts pass this many; until then its facts go in raw. */
export const digestMinFacts = () => g.__digestMin ?? Number(process.env.DIGEST_MIN_FACTS ?? 60);
/** The newest sources of a cohort stay raw facts, so recent detail is never compressed away. */
const RECENT_KEEP = Number(process.env.DIGEST_RECENT_SOURCES ?? 6);

/** Test hooks (development only): digest threshold, and a log of digest reads. */
export function setDigestMinForTests(n: number | null) {
  if (process.env.NODE_ENV === "production") return;
  g.__digestMin = n ?? undefined;
}
export function digestReadsForTests(reset = false) {
  const out = g.__digestReads ?? [];
  if (reset) g.__digestReads = [];
  return out;
}

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

const domainOf = (email: string) => (email.split("@")[1] || "").toLowerCase();

/** Every source linked to the contact that could feed a profile (automated emails excluded). */
export async function contactSources(contact: Contact): Promise<Source[]> {
  const users = await q<{ email: string }>(`SELECT email FROM users`);
  const internal = new Set(users.map((u) => u.email.toLowerCase()));
  const basisOf = (from: string) => {
    const f = from.toLowerCase();
    if (f === contact.email.toLowerCase()) return "contact";
    if (internal.has(f)) return "teammate";
    return domainOf(f) === domainOf(contact.email) ? "colleague" : "colleague";
  };
  const emails = await q(
    `SELECT e.id, e.sent_at, e.clean_text, e.from_email, e.from_name FROM emails e
       JOIN contact_email_links l ON l.email_id = e.id AND l.contact_id = $1
     WHERE e.noise IS NULL ORDER BY e.sent_at`,
    [contact.id],
  );
  const meetings = await q(
    `SELECT m.transcript_id, m.start_at,
       (SELECT string_agg(t.speaker_name || ':' || t.text, '|' ORDER BY t.ordinal) FROM transcript_entries t WHERE t.transcript_id = m.transcript_id) AS body
     FROM meetings m WHERE m.contact_ids @> $1::jsonb AND m.transcript_id IS NOT NULL ORDER BY m.start_at`,
    [JSON.stringify([contact.id])],
  );
  const notes = await q(
    `SELECT id, kind, text, author_name, created_at, updated_at FROM insights WHERE contact_id = $1 AND deleted_at IS NULL ORDER BY created_at`,
    [contact.id],
  );
  const flat = (s: string) => cleanText(String(s ?? "").replace(/\s+/g, " "));
  return [
    ...emails.map((e) => {
      const body = flat(e.clean_text);
      return {
        id: e.id as string,
        kind: "email" as const,
        date: day(e.sent_at),
        version: hash(String(e.clean_text ?? "")),
        verbatim: body.length <= VERBATIM_CHARS ? `${e.from_name} wrote: ${body}` : null,
        basis: basisOf(e.from_email),
      };
    }),
    ...meetings.map((m) => ({
      id: m.transcript_id as string,
      kind: "transcript" as const,
      date: day(m.start_at),
      version: hash(String(m.body ?? "")),
      verbatim: null,
      basis: "contact",
    })),
    ...notes.map((n) => {
      const body = flat(n.text);
      const correction = n.kind === "FEEDBACK";
      return {
        id: n.id as string,
        kind: "note" as const,
        date: day(n.updated_at || n.created_at),
        version: hash(`${n.text}|${n.updated_at ?? ""}`),
        verbatim: body.length <= VERBATIM_CHARS ? `${correction ? "CORRECTION" : "Note"} by ${n.author_name}: ${body}` : null,
        basis: correction ? "correction" : "teammate",
      };
    }),
  ];
}

/** The sources this viewer may use: the gate decides, per source. */
export function visibleSources(all: Source[], visible: VisibleContext) {
  return all.filter((s) =>
    s.kind === "email" ? visible.emailIds.includes(s.id) : s.kind === "transcript" ? visible.transcriptIds.includes(s.id) : visible.insightIds.includes(s.id),
  );
}

/* ------------------------------------------------------------------ */
/* Extraction: one source per call, cached                             */
/* ------------------------------------------------------------------ */

export interface CallCost {
  calls: number;
  tokensIn: number;
  tokensOut: number;
}
const noCost = (): CallCost => ({ calls: 0, tokensIn: 0, tokensOut: 0 });

async function storeFacts(contactId: string, src: Source, facts: Fact[], model: string | null, cost: CallCost) {
  // The source may have been edited or deleted while the model was reading it: store nothing then.
  const still =
    src.kind === "note"
      ? await q1(`SELECT 1 FROM insights WHERE id = $1 AND deleted_at IS NULL`, [src.id])
      : src.kind === "email"
        ? await q1(`SELECT 1 FROM emails WHERE id = $1`, [src.id])
        : await q1(`SELECT 1 FROM meetings WHERE transcript_id = $1`, [src.id]);
  if (!still) return;
  await q(`DELETE FROM source_facts WHERE contact_id = $1 AND source_id = $2`, [contactId, src.id]);
  for (const f of facts)
    await q(
      `INSERT INTO source_facts (id, contact_id, source_id, source_version, data) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
      [`${contactId}:${f.id}`, contactId, src.id, src.version, JSON.stringify(f)],
    );
  await q(
    `INSERT INTO source_extractions (contact_id, source_id, source_version, facts, model, tokens_in, tokens_out)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (contact_id, source_id) DO UPDATE SET source_version = $3, facts = $4, model = $5, tokens_in = $6, tokens_out = $7, extracted_at = now()`,
    [contactId, src.id, src.version, facts.length, model, cost.tokensIn, cost.tokensOut],
  );
}

async function extractOne(contact: Contact, src: Source, today: string): Promise<CallCost> {
  const cost = noCost();
  const asFact = (n: number, f: Omit<Fact, "id" | "sourceId">): Fact => ({ id: `${src.id}:${src.version}:${n}`, sourceId: src.id, ...f });
  if (src.verbatim) {
    await storeFacts(contact.id, src, [
      asFact(0, { text: src.verbatim, refs: [src.id], section: null, basis: src.basis, confidence: "high", asOf: src.date || null, person: null }),
    ], null, cost);
    return cost;
  }
  // Exactly one source goes into the prompt; renderEvidence has no other ids to show.
  const rendered = await renderEvidence(contact, {
    emailIds: src.kind === "email" ? [src.id] : [],
    transcriptIds: src.kind === "transcript" ? [src.id] : [],
    insightIds: src.kind === "note" ? [src.id] : [],
  });
  if (!rendered.refs.size) {
    await storeFacts(contact.id, src, [], null, cost);
    return cost;
  }
  const { system, user } = extractPrompt(contact, today, rendered.text);
  const result = await llmContext.run({ contactId: contact.id, viewerId: null, purpose: "extract", sourceId: src.id }, () =>
    completeJson(system, user, (v) => LlmFactsSchema.parse(v), { maxTokens: 3000, purpose: "extract" }),
  );
  cost.calls = 1;
  cost.tokensIn = result.tokensIn;
  cost.tokensOut = result.tokensOut;
  // A fact may only cite this source's own ids.
  const own = (refs: string[]) => [...new Set(refs.filter((r) => rendered.refs.has(r)))];
  const facts: Fact[] = [];
  for (const raw of result.value.facts) {
    const p = LlmFactSchema.safeParse(raw);
    if (!p.success) continue;
    const refs = own(p.data.sources);
    const text = cleanText(p.data.text);
    if (!refs.length || text.length < 3) continue;
    facts.push(asFact(facts.length, {
      text, refs, section: p.data.section, basis: p.data.basis, confidence: p.data.confidence,
      asOf: p.data.asOf?.slice(0, 10) ?? (src.date || null), person: p.data.person ?? null,
    }));
  }
  for (const raw of result.value.events) {
    const p = LlmEventSchema.safeParse(raw);
    if (!p.success) continue;
    const refs = own(p.data.sources);
    if (!refs.length) continue;
    const e = p.data;
    facts.push(asFact(facts.length, {
      text: cleanText(`${e.title}${e.detail ? `: ${e.detail}` : ""}`), refs, section: null, basis: src.basis, confidence: "high",
      asOf: src.date || null, person: null,
      event: { title: cleanText(e.title), start: e.start.slice(0, 10), end: e.end?.slice(0, 10) ?? null, time: e.time ?? null, kind: e.kind, detail: e.detail ? cleanText(e.detail) : null },
    }));
  }
  await storeFacts(contact.id, src, facts, result.model, cost);
  return cost;
}

/** Makes sure every given source has current facts. Each source is extracted once, whoever asks first. */
export async function ensureFacts(contact: Contact, sources: Source[], today: string): Promise<CallCost> {
  const done = await q<{ source_id: string; source_version: string }>(
    `SELECT source_id, source_version FROM source_extractions WHERE contact_id = $1`,
    [contact.id],
  );
  const have = new Map(done.map((d) => [d.source_id, d.source_version]));
  const todo = sources.filter((s) => have.get(s.id) !== s.version);
  const total = noCost();
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const src = todo[next++];
      const key = `${contact.id}:${src.id}:${src.version}`;
      let job = jobs.get(key);
      if (!job) {
        job = extractOne(contact, src, today).then((c) => {
          total.calls += c.calls;
          total.tokensIn += c.tokensIn;
          total.tokensOut += c.tokensOut;
        });
        jobs.set(key, job);
        job.finally(() => jobs.delete(key)).catch(() => {});
      }
      await job;
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
  return total;
}

/** Current facts of these sources (stale versions are never returned). */
export async function factsOf(contactId: string, sources: Source[]): Promise<Fact[]> {
  if (!sources.length) return [];
  const rows = await q<{ source_id: string; source_version: string; data: Fact }>(
    `SELECT source_id, source_version, data FROM source_facts WHERE contact_id = $1 AND source_id = ANY($2)`,
    [contactId, sources.map((s) => s.id)],
  );
  const version = new Map(sources.map((s) => [s.id, s.version]));
  return rows.filter((r) => version.get(r.source_id) === r.source_version).map((r) => r.data);
}

/** Deleting a source removes its facts and every digest that used it. */
export async function forgetSource(contactId: string, sourceId: string) {
  await q(`DELETE FROM source_facts WHERE contact_id = $1 AND source_id = $2`, [contactId, sourceId]);
  await q(`DELETE FROM source_extractions WHERE contact_id = $1 AND source_id = $2`, [contactId, sourceId]);
  await q(`DELETE FROM cohort_digests WHERE contact_id = $1 AND covers @> $2::jsonb`, [contactId, JSON.stringify([{ id: sourceId }])]);
}

/* ------------------------------------------------------------------ */
/* Rendering facts for a prompt                                        */
/* ------------------------------------------------------------------ */

const tags = (refs: string[]) => refs.map((r) => `[${r}]`).join("");

export function renderFact(f: Fact) {
  if (f.event) {
    const e = f.event;
    const when = `${e.start}${e.end ? ` to ${e.end}` : ""}${e.time ? ` ${e.time}` : ""}`;
    return `${tags(f.refs)} ${f.asOf ?? ""} EVENT ${e.kind} ${when} "${e.title}"${e.detail ? `: ${e.detail}` : ""}`;
  }
  return `${tags(f.refs)} ${f.asOf ?? ""} ${f.basis}${f.section ? `/${f.section}` : ""}${f.person ? ` (${f.person})` : ""}: ${f.text}`;
}

/* ------------------------------------------------------------------ */
/* Cohort digests                                                      */
/* ------------------------------------------------------------------ */

interface Digest {
  statements: Fact[];
  covers: { id: string; version: string }[];
}

/**
 * The digest of one audience's older facts. `sources` are exactly the sources whose audience is
 * `audience` (computed by the caller with sourceAudiences). Reused while every covered source is
 * still in the cohort unchanged and few new facts have arrived; otherwise rebuilt from facts only.
 */
async function ensureDigest(contact: Contact, audience: string, sources: Source[], cost: CallCost): Promise<Digest | null> {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const row = await q1<{ covers: Digest["covers"]; data: Fact[] }>(
    `SELECT covers, data FROM cohort_digests WHERE contact_id = $1 AND audience = $2`,
    [contact.id, audience],
  );
  const facts = (await factsOf(contact.id, sources)).filter((f) => !f.event);
  if (row) {
    const intact = row.covers.length > 0 && row.covers.every((c) => byId.get(c.id)?.version === c.version);
    const covered = new Set(row.covers.map((c) => c.id));
    const newer = facts.filter((f) => !covered.has(f.sourceId)).length;
    if (intact && newer < digestMinFacts()) return { statements: row.data, covers: row.covers };
    if (!intact) await q(`DELETE FROM cohort_digests WHERE contact_id = $1 AND audience = $2`, [contact.id, audience]);
  }
  if (facts.length < digestMinFacts()) return null;
  // Cover everything but the newest few sources, which stay as raw facts.
  const ordered = [...sources].sort((a, b) => a.date.localeCompare(b.date));
  const cover = ordered.slice(0, Math.max(0, ordered.length - RECENT_KEEP));
  const coverIds = new Set(cover.map((s) => s.id));
  const input = facts.filter((f) => coverIds.has(f.sourceId));
  if (input.length < digestMinFacts() / 2) return null;
  const allowed = new Set(input.flatMap((f) => f.refs));
  const { system, user } = digestPrompt(contact, input.map(renderFact).join("\n"));
  const result = await llmContext.run({ contactId: contact.id, viewerId: null, purpose: "digest", audience }, () =>
    completeJson(system, user, (v) => LlmDigestSchema.parse(v), { maxTokens: 6000, purpose: "digest" }),
  );
  cost.calls++;
  cost.tokensIn += result.tokensIn;
  cost.tokensOut += result.tokensOut;
  const statements: Fact[] = [];
  for (const raw of result.value.statements) {
    const p = LlmFactSchema.safeParse(raw);
    if (!p.success) continue;
    // A digest line may only cite the covered sources' own refs.
    const refs = [...new Set(p.data.sources.filter((r) => allowed.has(r)))];
    if (!refs.length) continue;
    statements.push({
      id: `d${statements.length}`, sourceId: sourceOfRef(refs[0]), text: cleanText(p.data.text), refs, section: p.data.section,
      basis: p.data.basis, confidence: p.data.confidence, asOf: p.data.asOf?.slice(0, 10) ?? null, person: p.data.person ?? null,
    });
  }
  const covers = cover.map((s) => ({ id: s.id, version: s.version }));
  await q(
    `INSERT INTO cohort_digests (contact_id, audience, covers, data, model, tokens_in, tokens_out) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (contact_id, audience) DO UPDATE SET covers = $3, data = $4, model = $5, tokens_in = $6, tokens_out = $7, created_at = now()`,
    [contact.id, audience, JSON.stringify(covers), JSON.stringify(statements), result.model, result.tokensIn, result.tokensOut],
  );
  return { statements, covers };
}

/* ------------------------------------------------------------------ */
/* Assembly input for one viewer                                       */
/* ------------------------------------------------------------------ */

export interface AssemblyInput {
  visible: VisibleContext;
  text: string;
  refs: Set<string>;
  facts: number;
  digests: string[];
  shared: CallCost;
}

/**
 * Everything one teammate's profile may be built from: digests of the audiences they belong to,
 * the raw facts of newer sources, and their own notes. Filtered by the gate first.
 */
export async function assemblyInput(contact: Contact, viewerId: string, today: string): Promise<AssemblyInput> {
  const visible = await getVisibleContext(viewerId, contact.id);
  const mine = visibleSources(await contactSources(contact), visible);
  const shared = await ensureFacts(contact, mine, today);
  const audiences = await sourceAudiences(contact.id);

  // Group by exact audience. Notes are author-only and always go in raw.
  const cohorts = new Map<string, Source[]>();
  const raw: Source[] = [];
  for (const s of mine) {
    const who = audiences.get(s.id) ?? [];
    if (!who.includes(viewerId)) continue; // cannot happen: the gate gave us this source
    if (s.kind === "note") raw.push(s);
    else {
      const key = audienceKey(who);
      if (!cohorts.has(key)) cohorts.set(key, []);
      cohorts.get(key)!.push(s);
    }
  }

  const lines: string[] = [];
  const digests: string[] = [];
  const covered = new Set<string>();
  const ids = new Set(mine.map((s) => s.id));
  for (const [key, sources] of cohorts) {
    const d = await ensureDigest(contact, key, sources, shared);
    if (!d) {
      raw.push(...sources);
      continue;
    }
    // Read gate: this viewer is in the audience and can see every covered source.
    if (!key.split(",").includes(viewerId) || !d.covers.every((c) => ids.has(c.id))) {
      raw.push(...sources);
      continue;
    }
    digests.push(key);
    (g.__digestReads ??= []).push({ viewerId, contactId: contact.id, audience: key, covers: d.covers.map((c) => c.id) });
    for (const c of d.covers) covered.add(c.id);
    if (d.statements.length) lines.push(`## DIGEST (${d.covers.length} earlier sources)`, ...d.statements.map(renderFact));
    raw.push(...sources.filter((s) => !covered.has(s.id)));
  }

  const facts = await factsOf(contact.id, raw);
  const coveredEvents = await factsOf(contact.id, mine.filter((s) => covered.has(s.id)));
  const plain = facts.filter((f) => !f.event).sort((a, b) => (a.asOf ?? "").localeCompare(b.asOf ?? ""));
  // Dated items are never digested: every one stays, with its own source.
  const events = [...facts, ...coveredEvents].filter((f) => f.event).sort((a, b) => a.event!.start.localeCompare(b.event!.start));
  if (plain.length) lines.push("## FACTS", ...plain.map(renderFact));
  if (events.length) lines.push("## DATED ITEMS", ...events.map(renderFact));

  // Last check before the prompt exists: every cited ref belongs to a visible source.
  const used = new Set<string>();
  const kept = lines.filter((l) => {
    const refs = [...l.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]).filter((r) => /^(email|insight|transcript)_/.test(r));
    if (refs.some((r) => !ids.has(sourceOfRef(r)))) return false;
    refs.forEach((r) => used.add(r));
    return true;
  });
  return { visible, text: kept.join("\n"), refs: used, facts: plain.length + events.length, digests, shared };
}

/** The current facts of specific sources this viewer can see (incremental updates). */
export async function newFacts(contact: Contact, viewerId: string, sourceIds: string[], today: string) {
  const visible = await getVisibleContext(viewerId, contact.id);
  const sources = visibleSources(await contactSources(contact), visible).filter((s) => sourceIds.includes(s.id));
  const shared = await ensureFacts(contact, sources, today);
  return { facts: await factsOf(contact.id, sources), shared, visible };
}
