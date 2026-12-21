import { q } from "./db";
import { SECTION_KEYS, type Profile, type VersionDiff } from "./types";

/**
 * The shared team profile (stretch goal: one profile, citations, no leak of restricted raw text).
 *
 * It is built from every teammate's sources, so some readers cannot open some of its citations.
 * Two rules keep restricted raw text out of it:
 * 1. The model is told to state facts in its own words (TEAM_RULES).
 * 2. Code enforces it before anything is stored (stripVerbatim): any sentence that repeats
 *    VERBATIM_WORDS or more consecutive words of any source of the contact is removed, from the
 *    profile, its History diff and its update summary. Facts, names and numbers stay; wording doesn't.
 * Opening a restricted citation returns metadata only (lib/queries.ts restrictedSource).
 */

export const TEAM_RULES = `

SHARED TEAM PROFILE
- This profile is shared with the whole team, and some readers cannot open every source it cites.
- State every fact in your own words. Never copy or quote sentences or phrases from an email, transcript or note, and never put source text in quotation marks. Names, titles, numbers and dates may be stated as facts.
- Never say whose mailbox or whose note a fact came from; the citation carries that.`;

export const VERBATIM_WORDS = 10;

const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9$%\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

function shingles(text: string, into: Set<string>) {
  const w = words(text);
  for (let i = 0; i + VERBATIM_WORDS <= w.length; i++) into.add(w.slice(i, i + VERBATIM_WORDS).join(" "));
}

/** Every run of VERBATIM_WORDS words that appears in any source of this contact (any mailbox, any note). */
export async function sourceShingles(contactId: string) {
  const set = new Set<string>();
  const emails = await q<{ subject: string | null; clean_text: string | null; body_text: string | null }>(
    `SELECT e.subject, e.clean_text, e.body_text FROM emails e JOIN contact_email_links l ON l.email_id = e.id WHERE l.contact_id = $1`,
    [contactId],
  );
  for (const e of emails) [e.subject, e.clean_text, e.body_text].forEach((t) => t && shingles(t, set));
  const lines = await q<{ text: string }>(
    `SELECT t.text FROM transcript_entries t JOIN meetings m ON m.transcript_id = t.transcript_id WHERE m.contact_ids @> $1::jsonb`,
    [JSON.stringify([contactId])],
  );
  for (const l of lines) shingles(l.text, set);
  const notes = await q<{ text: string; previous_text: string | null }>(
    `SELECT text, previous_text FROM insights WHERE contact_id = $1`,
    [contactId],
  );
  for (const n of notes) [n.text, n.previous_text].forEach((t) => t && shingles(t, set));
  return set;
}

/** True when the text repeats a run of VERBATIM_WORDS words from a source. */
export function copiesSource(text: string, set: Set<string>) {
  const w = words(text);
  for (let i = 0; i + VERBATIM_WORDS <= w.length; i++) if (set.has(w.slice(i, i + VERBATIM_WORDS).join(" "))) return true;
  return false;
}

/** Drops every sentence that copies source wording; keeps the rest. */
export function redact(text: string, set: Set<string>) {
  if (!text || !copiesSource(text, set)) return text;
  const out = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !copiesSource(s, set))
    .join(" ")
    .trim();
  // A copied run can straddle two sentences: then nothing of it is kept.
  return copiesSource(out, set) ? "" : out;
}

export async function stripVerbatim(
  contactId: string,
  profile: Profile,
  diff: VersionDiff | null,
  setSummary: (fn: (s: string) => string) => void,
) {
  const set = await sourceShingles(contactId);
  let removed = 0;
  const r = (t: string) => {
    const out = redact(t, set);
    if (out !== t) removed++;
    return out;
  };
  profile.summary.text = r(profile.summary.text);
  for (const key of SECTION_KEYS)
    profile.sections[key] = profile.sections[key]
      .map((c) => ({ ...c, text: r(c.text), label: c.label && copiesSource(c.label, set) ? null : c.label }))
      .filter((c) => c.text.length >= 3);
  profile.events = (profile.events ?? [])
    .map((e) => ({ ...e, title: r(e.title), detail: e.detail ? r(e.detail) : e.detail }))
    .filter((e) => e.title.length >= 3);
  if (diff) {
    diff.added = diff.added.map((a) => ({ ...a, text: r(a.text) })).filter((a) => a.text);
    diff.updated = diff.updated.map((u) => ({ ...u, before: r(u.before), after: r(u.after) })).filter((u) => u.after);
    diff.removed = diff.removed.map((x) => ({ ...x, text: r(x.text) })).filter((x) => x.text);
    diff.eventsAdded = diff.eventsAdded?.map((e) => ({ ...e, title: r(e.title) })).filter((e) => e.title);
    diff.eventsRemoved = diff.eventsRemoved?.map((e) => ({ ...e, title: r(e.title) })).filter((e) => e.title);
  }
  setSummary(r);
  if (removed) console.warn(`[agent] ${contactId}/team: removed ${removed} passage(s) that copied source wording`);
  return removed;
}
