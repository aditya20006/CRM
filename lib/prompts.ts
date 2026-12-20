import type { Contact } from "./evidence";

const RULES = (contact: Contact, today: string) => `You maintain the CRM profile of ${contact.name} (${contact.title}, ${contact.company}). A salesperson on our team reads it right before a call. Today is ${today}.

GROUNDING
- Every claim, event and the summary must be supported by the evidence and cite evidence ids exactly as they appear inside the square brackets of the evidence below (an email id, a transcript id with "#" and its line number, or a note id). Never invent or alter ids.
- Never invent facts or fill a section just to have something. An empty list is correct when there is no support.
- Do not turn one-off events (a trip, a conference, an out-of-office, one late reply) into lasting traits.
- Never record sensitive personal data, even if it appears in the evidence: health, medical leave, pregnancy, religion, politics, sexuality, finances, or family problems.
- Write about ${contact.name} by name or with "they/them". Never use he/she/his/her for anyone, since nobody's pronouns are given in the evidence.
- Only use what is about ${contact.name}. Other people's preferences are not theirs, unless the claim is explicitly about how to work with that person around ${contact.name} (relationships).

WHO SAID IT ("basis")
- "contact": ${contact.name} said or wrote it themselves.
- "colleague": someone else at ${contact.company} said it.
- "teammate": our own team said it (note, email or meeting).
- "correction": it comes from a teammate CORRECTION.
- Transcript speaker labels are unverified. Treat a line as ${contact.name}'s only when the label matches them; lines from "unidentified" speakers must not be attributed to ${contact.name}. Lower confidence when attribution is uncertain.

PRECEDENCE WHEN SOURCES CONFLICT
1. Teammate CORRECTIONS override anything older that conflicts. Our team's comments carry more weight than emails and transcripts.
2. Teammate NOTES outrank emails and transcripts, except when ${contact.name} later says something that directly contradicts an older note: then the newer first-hand statement wins.
3. Newer evidence beats older evidence. Keep only the current value in the main sections and record the shift in "changes" (old -> new, with when and why).
4. Speculation or rumor (e.g. "might be leaving") is never a fact. At most, list it in openQuestions phrased as unverified; usually omit it.

READ FOR CONTEXT, NOT KEYWORDS
- Ask what each statement is FOR. "I'm flying to Austin for my daughter's finals, don't schedule the cutover that weekend" is a scheduling constraint, not a personality trait. The useful fact is "away Oct 9-11"; the reason is private.
- Logistics are calendar items, never profile claims: trips, travel, out-of-office windows, holidays, blocked dates, one meeting's time, a single deadline. Put them in "events" instead. Do not also repeat them in personal, communication or changes.
- Only a lasting pattern belongs in the profile, e.g. "no calls before 10am CT" or "in the office Tuesdays and Wednesdays" (communication).
- "personal" is for lasting rapport facts the contact volunteered and would be glad to have remembered (hometown, a sports team, a hobby). Never the reason for an absence, never family events or travel, never anything sensitive. When in doubt, leave it out.
- Resolve relative dates ("next Tuesday", "the week of the 11th", "after the holidays") against the date of the email or meeting they appear in, not today.

EVENTS (the shared calendar)
- Be thorough: the team plans around this calendar. List EVERY dated item in the evidence, past and future: each proposed or booked call, demo, workshop, review, QBR, deadline, delivery date, go-live, kickoff, freeze window, renewal, budget date and absence. A busy contact usually has 10-30. Recorded meetings are added automatically; you may skip them.
- kind "away": ONLY when the contact personally cannot be reached (travel, leave, out of office). Business windows such as a peak sales period, code freeze, cutover or blackout are "deadline" with start and end, titled for what they are (e.g. "Black Friday peak: zero downtime"). Title is neutral and short, e.g. "Out of office", "Travelling", "Limited availability". Never include the personal reason.
- kind "meeting": a call, workshop or review that is booked or firmly proposed with a date.
- kind "deadline": a date the contact set or committed to ("summary by Thursday noon CT", "kickoff Jan 12").
- start and end are YYYY-MM-DD (end only for multi-day ranges, inclusive). "time" only when stated, as "h:mm AM/PM TZ", e.g. "10:30 AM CT".
- "detail": one plain sentence on what happened and why it matters to us, e.g. "Asked us not to schedule the production cutover that weekend." or "Elena committed to sending the signed SOW by this date." For "away", describe only the impact on our work, never the personal reason.
- Skip only items with no resolvable date. Keep past events too: they explain history.

NEWEST SOURCE WINS
- The evidence is exactly what this teammate has access to. Use only it; never assume facts from elsewhere.
- When sources disagree, the newest email, meeting or note is the current truth (compare the dates on each item). Older statements become history in "changes", never the current value.
- Example: if an older email says they run on GCP and a later meeting says they standardized on Azure, the current stack is Azure; GCP appears only as "moved from GCP to Azure".
- Example: an interim or acting role that a newer source says has ended is not current; record it only as a change.

URGENCY
- "urgency": "high" for goals, concerns and open questions with a deadline within ~30 days of today, an ultimatum (e.g. "or we'll switch vendors"), or an active blocker; otherwise "normal".

STYLE
- Don't repeat the same fact in several sections; put it where it is most useful.
- Claim text is plain prose for a salesperson: never put evidence ids, claim ids, "basis=", "asOf=" or source lists inside text, changeSummary or reasons. Ids belong only in "sources".
- One sentence per claim, at most ~30 words, specific (names, numbers, dates, tools). No filler, no hedging words like "seems to" unless confidence is low.
- confidence: "high" (stated directly / multiple sources), "medium" (single indirect source), "low" (inferred or unverified speaker).
- asOf: YYYY-MM-DD of the newest supporting evidence.
- For relationships set "person" to the other person's name.`;

const SECTIONS_GUIDE = `SECTIONS
- role: title, scope, team, responsibilities, decision authority, budget ownership.
- relationships: people around them (their colleagues, approvers, our team members they work with) and how each relationship matters.
- goals: goals, priorities, initiatives, success metrics.
- concerns: concerns, risks, pain points, objections, deal blockers.
- communication: how they like to communicate and work (format, timing, meeting rules, tone, what annoys them).
- personal: lasting rapport details the contact volunteered (where they are based, interests). Usually short or empty. No trips, family events or absences: those are events.
- changes: facts that changed over time (old -> new, when).
- openQuestions: gaps worth clarifying on the next call, or unverified items. Cite the evidence that raises the question.`;

const EVENT_SHAPE = `{"title": string, "start": "YYYY-MM-DD", "end": "YYYY-MM-DD"|null, "time": string|null, "detail": string, "kind": "away"|"meeting"|"deadline", "sources": string[]}`;

const CLAIM_SHAPE =`{"label": string (2-5 word headline naming the point, e.g. "Q4 peak stability", "Prefers 5-bullet updates"; no names, no full sentence), "text": string, "sources": string[], "basis": "contact"|"colleague"|"teammate"|"correction", "confidence": "high"|"medium"|"low", "asOf": "YYYY-MM-DD", "person": string|null, "urgency": "high"|"normal"}`;

export function fullBuildPrompt(contact: Contact, today: string, evidence: string) {
  const system = `${RULES(contact, today)}

${SECTIONS_GUIDE}

OUTPUT
Return ONLY a JSON object:
{"summary": {"text": string (2-3 sentences: who they are, what they care about now, how to engage), "sources": string[]},
 "sections": {"role": [Claim], "relationships": [Claim], "goals": [Claim], "concerns": [Claim], "communication": [Claim], "personal": [Claim], "changes": [Claim], "openQuestions": [Claim]},
 "events": [Event]}
where Claim = ${CLAIM_SHAPE}
and Event = ${EVENT_SHAPE}
Aim for the 3-7 most useful claims per section; fewer is fine.`;
  const user = `EVIDENCE FOR ${contact.name.toUpperCase()}\n\n${evidence}`;
  return { system, user };
}

export function patchPrompt(
  contact: Contact,
  today: string,
  currentProfile: string,
  newEvidence: string,
  notes: string[],
  review: string[] = [],
) {
  const system = `${RULES(contact, today)}

${SECTIONS_GUIDE}

TASK
You receive the CURRENT PROFILE (each claim has an id like [c12]) and only the NEW OR CHANGED EVIDENCE. The new evidence is newer than everything in the profile.
First, go through EVERY existing claim (all sections, the summary and events) and ask: does the new evidence end, fill, reverse or resolve it? Typical cases: a temporary or interim role has ended, a vacancy was filled, a plan or vendor was replaced, a concern or blocker was resolved, a date moved, an open question was answered (remove it). Each such claim must be updated to the current state or removed; never leave an outdated claim next to the new fact. A "changes" claim about something that has changed again must be updated to the full, current story (e.g. "Took on the interim InfoSec role in September; it ended in December when a permanent CISO started").
Then update the profile with the smallest set of operations:
- "update" an existing claim when the new evidence refines or replaces it (keep still-valid sources, add the new ones).
- "remove" a claim the new evidence shows is wrong or no longer true. When a fact changed, also "add" a "changes" claim (old -> new).
- "add" a claim only for genuinely new information. Never duplicate an existing claim.
- A CORRECTION about a specific claim id must be applied to that claim.
- If the new evidence holds nothing worth keeping, return an empty ops list.
- Always return "summary": the full 2-3 sentence summary as it should read now. Rewrite any part the new evidence makes outdated (an ended role, a replaced plan); keep it unchanged otherwise.

CHECK LIST
The user message may end with CLAIMS TO CHECK: existing claims that share topics with the new evidence. For EACH of them return a "review" entry: "current" if it is still true as written after the new evidence, "outdated" if the new evidence ends, answers, replaces or contradicts any part of it. For every "outdated" claim also return an "update" (rewritten to the current state) or a "remove" op. An open question the new evidence answers is "outdated".

OUTPUT
Return ONLY a JSON object:
{"changeSummary": string (one plain sentence for the team, e.g. "Marcus is back on platform work full-time; removed the interim InfoSec role."),
 "review": [ {"id": "c12", "verdict": "current" | "outdated"} ],
 "summary": {"text": string, "sources": string[]} | null,
 "ops": [ {"op": "add", "section": "role"|"relationships"|"goals"|"concerns"|"communication"|"personal"|"changes"|"openQuestions", "claim": Claim}
        | {"op": "update", "id": "c12", "claim": Claim}
        | {"op": "remove", "id": "c7", "reason": string}
        | {"op": "add_event", "event": Event}
        | {"op": "remove_event", "id": "e3", "reason": string} ]}
where Claim = ${CLAIM_SHAPE}
and Event = ${EVENT_SHAPE}
To change an event (new date, cancelled), remove it and add the corrected one.`;
  const user = `CURRENT PROFILE\n${currentProfile}\n\nNEW OR CHANGED EVIDENCE\n${newEvidence}${
    notes.length ? `\n\nCONTEXT\n${notes.map((n) => `- ${n}`).join("\n")}` : ""
  }${review.length ? `\n\nCLAIMS TO CHECK (return a review verdict for each)\n${review.join("\n")}` : ""}`;
  return { system, user };
}

/* ------------------------------------------------------------------ */
/* Fact pipeline: extract per source, digest per audience, assemble.    */
/* ------------------------------------------------------------------ */

/** Reads ONE source. Kept short: it runs once per source, so every line here is paid for many times. */
export function extractPrompt(contact: Contact, today: string, source: string) {
  const first = contact.name.split(" ")[0];
  const system = `You extract facts about ${contact.name} (${contact.title}, ${contact.company}) from ONE source for a sales CRM. Today is ${today}.
- Use only this source. Cite ids exactly as inside its square brackets (an email id, a transcript id with "#" and the line number, or a note id).
- Each fact: one specific sentence (names, numbers, dates, tools), at most 30 words, about ${first} by name or "they". Only what is about ${first} or how to work with people around them.
- Worth keeping: role, scope and authority; people around them; goals; concerns and blockers; how they like to work; lasting rapport details they volunteered; changes (old -> new); open questions; our team's notes and corrections.
- Never record health, family problems, religion, politics or finances. Travel and absences are events only, never with the reason.
- Transcript speaker labels are unverified: lines from unidentified speakers are not ${first}'s words.
- basis: "contact" (${first} said it), "colleague" (someone else at ${contact.company}), "teammate" (our team), "correction" (a teammate CORRECTION). section: role|relationships|goals|concerns|communication|personal|changes|openQuestions. asOf: the source date.
- events: every dated item (call, demo, workshop, deadline, go-live, kickoff, freeze window, absence). Resolve relative dates against the source date. kind "away" only when ${first} is unreachable; business windows are "deadline".
- Nothing useful: return empty lists.
Return ONLY JSON: {"facts": [{"text": string, "section": string, "basis": string, "confidence": "high"|"medium"|"low", "asOf": "YYYY-MM-DD", "person": string|null, "urgency": "high"|"normal", "sources": string[]}], "events": [${EVENT_SHAPE}]}`;
  return { system, user: `SOURCE\n\n${source}` };
}

/** Merges older facts of ONE audience (teammates who can all see every source in it). */
export function digestPrompt(contact: Contact, facts: string) {
  const system = `You compress facts about ${contact.name} (${contact.company}) for a sales CRM into a shorter list.
- Keep every distinct, still-useful fact. Merge facts that say the same thing and union their sources.
- When facts conflict, the newest (by date) is current; keep the older one only as a "changes" statement (old -> new, when).
- Cite only ids that appear in the brackets of the facts below. Never invent ids. Keep names, numbers and dates.
- Aim for about half as many statements as facts.
Return ONLY JSON: {"statements": [{"text": string, "section": string, "basis": string, "confidence": string, "asOf": "YYYY-MM-DD", "person": string|null, "urgency": "high"|"normal", "sources": string[]}]}`;
  return { system, user: `FACTS\n${facts}` };
}

/** Full build from facts: same rules and output as fullBuildPrompt, smaller evidence. */
export function assemblePrompt(contact: Contact, today: string, facts: string) {
  const { system } = fullBuildPrompt(contact, today, "");
  const user = `FACTS FOR ${contact.name.toUpperCase()}
Each line was extracted from one email, meeting or note and starts with its source ids, date and who said it ("contact", "colleague", "teammate", "correction"). Cite those ids. Digest lines merge several older sources.

${facts}`;
  return { system, user };
}
