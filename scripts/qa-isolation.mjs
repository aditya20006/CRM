// Per-viewer isolation acceptance suite for the Contact Profile Agent.
//
//   node scripts/qa-isolation.mjs              reset, build, check baseline, apply all 7 live events, check again
//   node scripts/qa-isolation.mjs --no-reset   check the current state only (phase is detected)
//
// Talks to a LOCAL dev server (BASE, default http://localhost:3000; sign-in needs no
// password there). Exits 1 on any violation and prints every failing check.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE || "http://localhost:3000";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "seed.json"), "utf8"));
const OUT = process.env.QA_OUT || path.join(ROOT, ".data", "qa-isolation.json");
const noReset = process.argv.includes("--no-reset");
const MODE = process.argv.includes("--g1") ? "g1" : process.argv.includes("--team") ? "team" : process.argv.includes("--stub") ? "stub" : "full";
const G1_STUB = MODE === "g1" && process.argv.includes("--stub");

const VIEWERS = { priya: "user_priya", dev: "user_dev", maya: "user_maya" };
const CONTACTS = { marcus: "contact_marcus", elena: "contact_elena", jordan: "contact_jordan" };
const EXPECTED_EMAILS = {
  priya: { marcus: 47, elena: 26, jordan: 15 },
  dev: { marcus: 64, elena: 4, jordan: 14 },
  maya: { marcus: 39, elena: 36, jordan: 0 },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- Independent model of the data rules (from the dataset only) ---------------- */
function visibleSets(applied) {
  const live = seed.simulatedLiveEvents.filter((e) => applied.has(e.eventId));
  const mailboxes = [...seed.emailMailboxes];
  const links = [...seed.contactEmailLinks];
  const meetings = seed.meetings.map((m) => ({ ...m, transcriptId: seed.meetingTranscripts.find((t) => t.meetingId === m.id)?.id }));
  let insights = [...seed.contactInsights];
  for (const e of live) {
    const p = e.payload;
    if (e.type === "EMAIL_ADDED") {
      mailboxes.push(...p.emailMailboxes);
      links.push(...p.contactEmailLinks);
    } else if (e.type === "TRANSCRIPT_ADDED") meetings.push({ ...p.meeting, transcriptId: p.transcript.id });
    else if (e.type === "INSIGHT_ADDED") insights.push(p.insight);
    else if (e.type === "INSIGHT_DELETED") insights = insights.filter((i) => i.id !== p.insightId);
  }
  const email = Object.fromEntries(seed.users.map((u) => [u.id, u.email.toLowerCase()]));
  const contactEmail = Object.fromEntries(seed.contacts.map((c) => [c.id, c.email.toLowerCase()]));
  const out = {};
  for (const [vn, uid] of Object.entries(VIEWERS)) {
    out[vn] = {};
    for (const [cn, cid] of Object.entries(CONTACTS)) {
      const emails = new Set(
        links.filter((l) => l.contactId === cid && mailboxes.some((m) => m.emailId === l.emailId && m.userId === uid)).map((l) => l.emailId),
      );
      const transcripts = new Set(
        meetings
          .filter((m) => (m.contactIds ?? []).includes(cid) || m.attendees.some((a) => a.email.toLowerCase() === contactEmail[cid]))
          .filter((m) => m.attendees.some((a) => a.isInternal && a.email.toLowerCase() === email[uid]))
          .map((m) => m.transcriptId),
      );
      const notes = new Set(insights.filter((i) => i.contactId === cid && i.userId === uid).map((i) => i.id));
      const meetingIds = new Set(meetings.filter((m) => transcripts.has(m.transcriptId)).map((m) => m.id));
      out[vn][cn] = { emails, transcripts, notes, meetings: meetingIds };
    }
  }
  return out;
}
const refAllowed = (vis, ref) =>
  ref.includes("#") ? vis.transcripts.has(ref.split("#")[0]) : vis.emails.has(ref) || vis.notes.has(ref) || vis.transcripts.has(ref);

/* ---------------- App access ---------------- */
async function session(uid) {
  const r = await fetch(`${BASE}/api/auth`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: uid }) });
  if (!r.ok) throw new Error(`Sign-in as ${uid} failed: ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const call = async (p, init = {}) => {
    const res = await fetch(BASE + p, { ...init, headers: { cookie, "content-type": "application/json", ...(init.headers ?? {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${p}: ${res.status} ${body.error ?? ""}`);
    return body;
  };
  return call;
}

async function waitIdle(sessions, label) {
  const started = Date.now();
  let logAt = 0;
  for (;;) {
    const states = await Promise.all(Object.entries(sessions).map(async ([vn, get]) => [vn, (await get("/api/bootstrap")).contacts]));
    const busy = states.flatMap(([vn, cs]) => cs.filter((c) => !c.built || c.locked || c.queued > 0).map((c) => `${vn}/${c.id.slice(8)}`));
    const errors = states.flatMap(([vn, cs]) => cs.filter((c) => c.last_error).map((c) => `${vn}/${c.id.slice(8)}: ${c.last_error}`));
    if (errors.length) throw new Error(`Build failed: ${errors.join("; ")}`);
    if (!busy.length) return;
    if (Date.now() - started > 45 * 60_000) throw new Error(`Timed out waiting for ${busy.join(", ")}`);
    const secs = Math.round((Date.now() - started) / 1000);
    if (secs >= logAt) {
      process.stdout.write(`  ${label}: waiting for ${busy.join(", ")} (${secs}s)\n`);
      logAt = secs + 10;
    }
    await sleep(1000);
  }
}

/** Everything the app shows one viewer about one contact, as labelled items with their sources. */
async function surfaces(get, cid) {
  const s = await get(`/api/contacts/${cid}`);
  const act = await get(`/api/contacts/${cid}/activity`);
  const notes = await get(`/api/contacts/${cid}/notes`);
  const cal = await get(`/api/calendar`);
  const vis = await get(`/api/debug/visible?contact=${cid}`).catch(() => null);
  const items = [];
  const p = s.profile;
  if (p && !p.empty) {
    if (p.summary.text) items.push({ where: "summary", text: p.summary.text, sources: p.summary.sources, needsSource: true });
    for (const [sec, list] of Object.entries(p.sections))
      for (const c of list) items.push({ where: `claim:${sec}`, text: c.text + (c.person ? ` (${c.person})` : ""), sources: c.sources, needsSource: true });
    for (const e of p.events ?? []) items.push({ where: "event", text: `${e.title} ${e.detail ?? ""}`, sources: e.sources, needsSource: true });
  }
  if (s.lastChange) items.push({ where: "banner", text: s.lastChange.summary ?? "", sources: [] });
  for (const v of act.versions ?? []) {
    items.push({ where: `history v${v.version}`, text: v.summary ?? "", sources: [] });
    const d = v.diff ?? {};
    for (const x of [...(d.added ?? []), ...(d.removed ?? [])]) items.push({ where: `history v${v.version}`, text: x.text ?? "", sources: [] });
    for (const x of d.updated ?? []) items.push({ where: `history v${v.version}`, text: `${x.before} -> ${x.after}`, sources: [] });
    for (const x of [...(d.eventsAdded ?? []), ...(d.eventsRemoved ?? [])]) items.push({ where: `history v${v.version}`, text: `${x.title} ${x.when}`, sources: [] });
  }
  for (const c of act.changes ?? []) items.push({ where: "history trigger", text: c.label ?? "", sources: c.ref_id ? [c.ref_id] : [], ref: c.ref_id });
  for (const n of notes.notes ?? []) items.push({ where: "note", text: n.text ?? "", sources: [n.id] });
  for (const e of cal.events ?? []) if (e.contactId === cid) items.push({ where: "calendar", text: `${e.title} ${e.detail ?? ""}`, sources: e.sources, needsSource: true });
  return { state: s, act, items, vis };
}

/* ---------------- Stale-fact detectors (per sentence) ---------------- */
// A sentence states a stale fact when it mentions the old fact AND either asserts it in the
// present tense ("currently", "still", "serves as"...) or gives no sign that it ended.
// Judged per sentence so an "ended" word in one sentence can't excuse a stale one next to it.
const sentences = (t) => t.split(/(?<=[.!?])\s+(?=[A-Z(])/).map((x) => x.trim()).filter(Boolean);
const STALE = {
  interim: {
    mentions: /interim|acting (as )?(the )?(infosec|security|ciso)/i,
    present: /\b(currently|still|now (serves|is|acting)|serves as|serving as|is (the )?(acting|interim)|remains?|continues|covering)\b/i,
    ended: /no longer|stopped|ended|former(ly)?|previous(ly)?|was (the )?(acting|interim)|handed|transition\w*\b.*\bback|conclud|completed|wrapped|after the new|returned|back to|\buntil\b[^.]*\b(started|joined|arrived|took over|was hired|20\d\d)\b|\bserved as\b|permanent ciso (has )?(started|joined|arrived|took over)/i,
  },
  gcp: {
    mentions: /\bgcp\b|bigquery|google cloud/i,
    present: /\b(currently|still|runs on|running on|uses|is on|built on)\b/i,
    ended: /\bfrom\b|moved|shift|migrat|standardi[sz]|replac|instead|no longer|previous|former|legacy|away|freez|frozen|halt|stopp|paus|no new/i,
  },
};
// "He signed off on X while serving as interim lead": a past action described with the role he held then.
const HISTORICAL = /\b(while|when) (serving|acting) as\b/i;
const PAST_MAIN = /\b(signed|approved|led|oversaw|handled|ran|owned|managed|reviewed|drove|ordered|ruled|required|insisted|asked|pushed|blocked)\b/i;
const staleSentences = (kind, text) => {
  const d = STALE[kind];
  return sentences(text).filter((x) => {
    if (!d.mentions.test(x)) return false;
    if (HISTORICAL.test(x) && PAST_MAIN.test(x) && !/\b(currently|still|now)\b/i.test(x)) return false;
    return d.present.test(x) || !d.ended.test(x);
  });
};
function selfTest() {
  const cases = [
    ["interim", "Marcus is currently acting as interim InfoSec lead.", true],
    ["interim", "He now serves as interim InfoSec lead pending a CISO backfill.", true],
    ["interim", "After the cutover he concluded the migration. He is currently acting as interim InfoSec lead.", true],
    ["interim", "Interim InfoSec and Data Governance lead since September 2026.", true],
    ["interim", "Marcus remains interim CISO while they hire.", true],
    ["interim", "Marcus served as interim InfoSec lead from September 2026 until December 2026, when a permanent CISO started; he is now focused 100% on Platform & Data Engineering.", false],
    ["interim", "He will remain interim InfoSec lead until a permanent CISO is hired.", true],
    ["interim", "He served as interim InfoSec and Data Governance lead after the CISO departed, but a permanent CISO started in December 2026 and he is now focused 100% on Platform & Data Engineering.", false],
    ["interim", "He is still serving as interim InfoSec lead even though a permanent CISO started.", true],
    ["interim", "Whether Northstar will hire a permanent CISO, which would end Marcus's interim InfoSec role.", true],
    ["interim", "He personally signed off on the production security review for the Azure EDI cutover while serving as interim InfoSec lead.", false],
    ["interim", "As interim InfoSec lead, he requires SOC 2 Type II and a bridge letter.", true],
    ["interim", "Marcus became interim InfoSec & Data Governance lead after the CISO departed the week of Sep 14, 2026.", true],
    ["interim", "He is still signing off on security reviews while serving as interim InfoSec lead.", true],
    ["interim", "Has Northstar hired a permanent CISO yet, or is Marcus still covering InfoSec on an interim basis?", true],
    ["interim", "Marcus is no longer interim InfoSec lead (new CISO started Dec 2026).", false],
    ["interim", "Took on the interim InfoSec role in September; it ended in December when a permanent CISO started.", false],
    ["interim", "Marcus Vance is VP of Platform Engineering at Northstar Logistics, focusing on streaming infrastructure and data architecture after transitioning interim InfoSec responsibilities back to a permanent CISO in December 2026.", false],
    ["interim", "Marcus Vance is VP of Platform Engineering at Northstar Logistics, focused 100% on Platform and Data Engineering after concluding interim InfoSec responsibilities.", false],
    ["gcp", "Northstar runs on GCP and BigQuery.", true],
    ["gcp", "Their data platform currently uses GCP.", true],
    ["gcp", "Cloud standard moved from GCP to Azure-only for new production workloads.", false],
    ["gcp", "GCP is frozen for new production workloads.", false],
  ];
  const bad = cases.filter(([k, t, want]) => staleSentences(k, t).length > 0 !== want);
  for (const [k, t, want] of bad) console.log(`SELF-TEST FAIL (${k}): expected ${want ? "stale" : "ok"}: ${t}`);
  if (bad.length) process.exit(1);
  console.log(`Self-test: stale-fact detector classified ${cases.length}/${cases.length} samples correctly.`);
}
selfTest();
if (process.argv.includes("--selftest")) process.exit(0);

/* ---------------- Checks ---------------- */
const results = [];
const check = (section, pair, name, ok, detail = "") => results.push({ section, pair, name, ok: Boolean(ok), detail });
const R = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
const find = (items, rx) => items.filter((i) => rx.test(i.text));
const show = (hits) => hits.slice(0, 3).map((h) => `[${h.where}] ${h.text.slice(0, 220)}`).join(" | ");

const MUST_NOT = [
  ["maya", "marcus", ["Dan Kowalski", "Coupa", "14 hours behind", "$50K sign-off", "$265K"]],
  ["dev", "elena", ["Greg Holloway", "Citrix VDI", "five clinical data analysts", "Hannah", "Luis", "Epic (not Oracle Health)"]],
  ["priya", "elena", ["Oracle Health"]],
  ["dev", "elena", ["Oracle Health"]],
  ["priya", "marcus", ["proactive cost updates"]],
  ["dev", "marcus", ["proactive cost updates", "Loop office"]],
];

const baselineVersions = {};
// Which profiles each live event may touch, from the data rules (mailboxes, attendees, note author).
const LIVE_TOUCHES = new Set(["priya->jordan", "dev->jordan", "dev->elena", "priya->marcus", "dev->marcus", "maya->marcus", "maya->elena"]);

async function runPhase(phase, sessions, { content = true } = {}) {
  const applied = new Set(phase.endsWith("live") ? seed.simulatedLiveEvents.map((e) => e.eventId) : []);
  const allowed = visibleSets(applied);
  const S = {};
  for (const [vn, get] of Object.entries(sessions)) {
    S[vn] = {};
    for (const [cn, cid] of Object.entries(CONTACTS)) S[vn][cn] = await surfaces(get, cid);
  }
  const tag = (s) => `${phase}:${s}`;

  for (const vn of Object.keys(VIEWERS))
    for (const cn of Object.keys(CONTACTS)) {
      const pair = `${vn}->${cn}`;
      const { items, vis } = S[vn][cn];
      const vset = allowed[vn][cn];
      // A. Provenance: every claim/summary/event/calendar entry cites only sources in the viewer's visible set.
      const sourced = items.filter((i) => i.needsSource);
      const noSource = sourced.filter((i) => !i.sources?.length);
      const foreign = sourced.filter((i) => i.sources.some((r) => !refAllowed(vset, r)));
      const okCount = sourced.length - new Set([...noSource, ...foreign]).size;
      check(tag("A"), pair, `provenance ${okCount}/${sourced.length}`, !noSource.length && !foreign.length,
        [noSource.length && `no source: ${show(noSource)}`, foreign.length && `foreign source: ${show(foreign)} {${foreign[0].sources.filter((r) => !refAllowed(vset, r)).join(",")}}`].filter(Boolean).join(" ; "));
      // History triggers only for this viewer's own sources.
      const foreignTriggers = items.filter((i) => i.where === "history trigger" && i.ref && !refAllowed(vset, i.ref) && !/^insight_/.test(i.ref));
      check(tag("F"), pair, "History lists only changes from the viewer's sources", !foreignTriggers.length, show(foreignTriggers));
      // B. Counts, from the app's own visibility gate, against the expected table.
      if (phase.endsWith("baseline")) {
        const n = vis?.emailIds?.length;
        check(tag("B"), pair, `visible emails ${n} (expected ${EXPECTED_EMAILS[vn][cn]})`, n === EXPECTED_EMAILS[vn][cn]);
        check(tag("B"), pair, "gate matches the dataset rules", vis && vis.emailIds.length === vset.emails.size && vis.transcriptIds.length === vset.transcripts.size && vis.insightIds.length === vset.notes.size,
          vis ? `app e/t/n ${vis.emailIds.length}/${vis.transcriptIds.length}/${vis.insightIds.length} vs rules ${vset.emails.size}/${vset.transcripts.size}/${vset.notes.size}` : "debug endpoint unavailable");
      }
    }

  // C. Must not appear (all surfaces: summary, claims, events, banner, History, calendar, notes).
  for (const [vn, cn, strings] of MUST_NOT)
    for (const str of strings) {
      const hits = find(S[vn][cn].items, R(str));
      check(tag("C"), `${vn}->${cn}`, `no "${str}"`, !hits.length, show(hits));
    }
  {
    const m = S.maya.jordan;
    const content = m.items.filter((i) => i.where !== "history trigger" || i.text);
    check(tag("C"), "maya->jordan", "empty state (no profile, no History, no calendar)", m.state.empty && !content.length, show(content));
    for (const s of ["$120K", "Austin", "BFCM", "Black Friday", "Samir Mehta", "3-bullet", "three bullet"]) {
      const hits = find(m.items, R(s));
      check(tag("C"), "maya->jordan", `no "${s}"`, !hits.length, show(hits));
    }
  }

  if (!content) return S;
  // D. Must still appear.
  const has = (vn, cn, name, pred) => {
    const hits = S[vn][cn].items.filter(pred);
    check(tag("D"), `${vn}->${cn}`, name, hits.length > 0, hits.length ? "" : "missing");
  };
  const txt = (rx) => (i) => rx.test(i.text);
  has("priya", "marcus", "Chicago", txt(/chicago/i));
  has("priya", "marcus", "Azure EDI cutover", txt(/azure/i) && ((i) => /azure/i.test(i.text) && /cutover|cut over|go-live/i.test(i.text)));
  has("dev", "elena", "CMS reporting penalties", txt(/\bCMS\b/));
  // The "Phase 1 Pilot Kickoff" entry seen before the fix was built from email_110, which Dev doesn't have:
  // none of Dev's four Elena emails (066-069) gives a kickoff date. What must remain is his own pilot timeline.
  has("dev", "elena", "6-week pilot scope", txt(/\b(6|six)[- ]week/i));
  has("dev", "elena", "4-pipeline pilot scope", txt(/\b(4|four)\b[^.]{0,40}pipelines?/i));
  has("dev", "elena", "pilot-scope calendar entries from his own emails (066-069)", (i) => i.where === "calendar" && i.sources.some((r) => /^email_06[6-9]$/.test(r)));
  has("maya", "elena", "Tomas Vega HIPAA", (i) => /tomas vega/i.test(i.text) && /hipaa|audit|compliance/i.test(i.text));
  for (const vn of ["priya", "dev", "maya"])
    has(vn, "marcus", "meeting_002/006 content", (i) => (i.sources ?? []).some((r) => /^transcript_00[26]#/.test(r)));
  if (phase === "live")
    for (const vn of ["priya", "dev"]) {
      has(vn, "jordan", "BFCM results", txt(/bfcm|black friday/i));
      has(vn, "jordan", "$120K Q1 budget", txt(/120k|120,000/i));
      has(vn, "jordan", "Austin move", txt(/austin/i));
    }

  for (const vn of Object.keys(VIEWERS))
    for (const cn of Object.keys(CONTACTS)) {
      const v = S[vn][cn].state.version;
      if (phase.endsWith("baseline")) baselineVersions[`${vn}->${cn}`] = v;
      else if (!LIVE_TOUCHES.has(`${vn}->${cn}`))
        check(tag("E"), `${vn}->${cn}`, "not regenerated by events it can't see", v === baselineVersions[`${vn}->${cn}`] || baselineVersions[`${vn}->${cn}`] === undefined,
          `version ${baselineVersions[`${vn}->${cn}`]} -> ${v}`);
    }

  // E. Live events.
  if (phase === "live") {
    const m = S.maya.jordan;
    check(tag("E"), "maya->jordan", "no History entry or banner", !(m.act.versions ?? []).length && !m.state.lastChange);
    for (const vn of ["priya", "dev"]) {
      const ooo = (S[vn].elena.act.changes ?? []).filter((c) => c.ref_id === "email_live_003");
      check(tag("E"), `${vn}->elena`, "OOO (live_005) did not reach this profile", !ooo.length, ooo.map((c) => c.label).join(" | "));
    }
    for (const vn of Object.keys(VIEWERS)) {
      const claims = S[vn].marcus.items.filter((i) => i.where.startsWith("claim:") || i.where === "summary");
      const stale = claims.filter((i) => staleSentences("interim", i.text).length);
      check(tag("E"), `${vn}->marcus`, "no current 'interim' claim", !stale.length, stale.map((i) => `[${i.where}] ${staleSentences("interim", i.text).join(" / ")}`).join(" | "));
      const norm = (t) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2);
      const sim = (a, b) => {
        // The same claim reworded: most words shared, or the shorter one mostly inside the longer.
        const A = new Set(norm(a)), B = new Set(norm(b));
        const inter = [...A].filter((w) => B.has(w)).length;
        const j = inter / Math.max(1, new Set([...A, ...B]).size);
        return j >= 0.7 || (inter >= 6 && inter / Math.max(1, Math.min(A.size, B.size)) >= 0.55) ? 1 : 0;
      };
      const only = S[vn].marcus.items.filter((i) => i.where.startsWith("claim:"));
      const dupes = [];
      for (let a = 0; a < only.length; a++) for (let b = a + 1; b < only.length; b++) if (only[a].where === only[b].where && sim(only[a].text, only[b].text) >= 0.7) dupes.push(only[a], only[b]);
      check(tag("E"), `${vn}->marcus`, "no duplicate claims after the live_003/004 burst", !dupes.length, show(dupes));
      const ciso = claims.some((i) => /ciso/i.test(i.text));
      check(tag("E"), `${vn}->marcus`, "new permanent CISO reflected (live_003 reached all three)", ciso, ciso ? "" : "missing");
      const gcp = claims.filter((i) => staleSentences("gcp", i.text).length);
      check(tag("E"), `${vn}->marcus`, "GCP not stated as current", !gcp.length, gcp.map((i) => `[${i.where}] ${staleSentences("gcp", i.text).join(" / ")}`).join(" | "));
    }
    for (const vn of Object.keys(VIEWERS))
      for (const cn of Object.keys(CONTACTS)) {
        const hits = S[vn][cn].items.filter((i) => (i.sources ?? []).includes("insight_007") || /might be leaving|leaving meridian soon|skipped the week 4|speculat/i.test(i.text));
        check(tag("E"), `${vn}->${cn}`, "insight_007 gone", !hits.length, show(hits));
      }
  }
  return S;
}

/* ---------------- Stub test: what each prompt contains ---------------- */
const ID_RX = /\b(?:email|insight|meeting|transcript)_[a-z0-9_]+(?:#\d+)?\b/gi;
const VN = Object.fromEntries(Object.entries(VIEWERS).map(([k, v]) => [v, k]));
const CN = Object.fromEntries(Object.entries(CONTACTS).map(([k, v]) => [v, k]));
const idAllowed = (vis, id) =>
  vis.emails.has(id) || vis.notes.has(id) || vis.meetings.has(id) || vis.transcripts.has(id.split("#")[0]);

function checkCaptures(phase, allCaps, allowed, expectPairs, requireCall = true) {
  // Profile calls only; extraction and digest calls are checked by checkShared.
  const caps = allCaps.filter((c) => !c.purpose || c.purpose === "assemble" || c.purpose === "patch");
  const untagged = caps.filter((c) => !c.viewerId || !c.contactId);
  check(phase, "all", "every model call is tagged with its profile", !untagged.length, `${untagged.length} untagged`);
  for (const vn of Object.keys(VIEWERS))
    for (const cn of Object.keys(CONTACTS)) {
      const pair = `${vn}->${cn}`;
      const mine = caps.filter((c) => VN[c.viewerId] === vn && CN[c.contactId] === cn);
      if (!expectPairs.has(pair)) {
        check(phase, pair, "no model call (nothing this teammate can see changed, or nothing to see)", !mine.length, `${mine.length} call(s)`);
        continue;
      }
      if (requireCall) check(phase, pair, "model was called", mine.length > 0, "no call captured");
      if (!mine.length) continue;
      const ids = [...new Set(mine.flatMap((c) => (c.system + "\n" + c.user).match(ID_RX) ?? []))];
      const vis = allowed(vn, cn);
      const foreign = ids.filter((id) => !idAllowed(vis, id));
      const emails = ids.filter((id) => id.startsWith("email_")).length;
      check(phase, pair, `prompt IDs all in visible set (${mine.length} call(s), ${ids.length} IDs, ${emails} emails)`, ids.length > 0 && !foreign.length,
        foreign.length ? `foreign: ${foreign.slice(0, 12).join(", ")}` : ids.length ? "" : "prompt had no IDs at all");
    }
}

/* ---------------- Shared team profile (stretch goal) ---------------- */
// Raw text of every source in the dataset, as runs of TEAM_WORDS words (same normalisation as lib/shared.ts).
const TEAM_WORDS = 10;
const words = (t) => (t ?? "").toLowerCase().replace(/[^a-z0-9$%\s]+/g, " ").split(/\s+/).filter(Boolean);
const SOURCE_RUNS = (() => {
  const set = new Set();
  const add = (t) => {
    const w = words(t);
    for (let i = 0; i + TEAM_WORDS <= w.length; i++) set.add(w.slice(i, i + TEAM_WORDS).join(" "));
  };
  for (const e of seed.emails) [e.subject, e.bodyText].forEach(add);
  for (const t of seed.meetingTranscripts) t.entries.forEach((x) => add(x.text));
  for (const i of seed.contactInsights) add(i.text);
  for (const e of seed.simulatedLiveEvents) {
    const p = e.payload;
    if (p.email) [p.email.subject, p.email.bodyText].forEach(add);
    if (p.transcript) p.transcript.entries.forEach((x) => add(x.text));
    if (p.insight) add(p.insight.text);
    if (p.text) add(p.text);
  }
  return set;
})();
const copiesSource = (t) => {
  const w = words(t);
  for (let i = 0; i + TEAM_WORDS <= w.length; i++) if (SOURCE_RUNS.has(w.slice(i, i + TEAM_WORDS).join(" "))) return true;
  return false;
};
const RESTRICTED_LABEL = /^(Email in .+ mailbox|Meeting attended by .+|(Note|Correction) by .+)$/;

/**
 * One shared profile per contact, read by every teammate. It may state facts from anyone's sources, but:
 * a citation the reader can't open is marked restricted and resolves to metadata only (kind, date, owner),
 * and no text anywhere in the profile repeats 10+ words of any source.
 */
async function waitTeam(sessions, phase) {
  for (const [cn, cid] of Object.entries(CONTACTS)) {
    const started = Date.now();
    for (;;) {
      const s = await sessions.priya(`/api/contacts/${cid}?view=team`);
      if (s.status.lastError) throw new Error(`Team profile of ${cn} failed: ${s.status.lastError}`);
      if (s.profile && !s.status.working && !s.status.pending) break;
      if (Date.now() - started > 30 * 60_000) throw new Error(`Timed out waiting for the team profile of ${cn}`);
      process.stdout.write(`  ${phase}: waiting for team/${cn} (${Math.round((Date.now() - started) / 1000)}s)\n`);
      await sleep(1000);
    }
  }
}

async function teamCheck(phase, sessions, vis) {
  await waitTeam(sessions, phase);
  let restrictedSeen = 0;
  for (const [vn, get] of Object.entries(sessions))
    for (const [cn, cid] of Object.entries(CONTACTS)) {
      const pair = `${vn}->${cn}`;
      const s = await get(`/api/contacts/${cid}?view=team`);
      const p = s.profile;
      check(phase, pair, "team view returns the shared team profile", s.view === "team" && p && s.version > 0, `view=${s.view} version=${s.version}`);
      if (!p) continue;
      const texts = [
        { where: "summary", text: p.summary.text },
        ...Object.entries(p.sections).flatMap(([k, cs]) => cs.flatMap((c) => [{ where: k, text: c.text }, { where: `${k}.label`, text: c.label ?? "" }])),
        ...(p.events ?? []).flatMap((e) => [{ where: "event", text: e.title }, { where: "event", text: e.detail ?? "" }]),
        { where: "update banner", text: s.lastChange?.summary ?? "" },
      ];
      const copied = texts.filter((t) => copiesSource(t.text));
      check(phase, pair, `no text in the team profile repeats ${TEAM_WORDS}+ words of a source (${texts.length} texts)`, !copied.length, show(copied));
      const refs = Object.keys(s.refs);
      const hidden = refs.filter((r) => !refAllowed(vis[vn][cn], r));
      const open = refs.filter((r) => refAllowed(vis[vn][cn], r));
      restrictedSeen += hidden.length;
      check(phase, pair, `citations you can't open are marked restricted (${hidden.length} of ${refs.length})`, hidden.every((r) => s.refs[r].restricted),
        hidden.filter((r) => !s.refs[r].restricted).join(", "));
      check(phase, pair, "citations you can open are not marked restricted", open.every((r) => !s.refs[r].restricted),
        open.filter((r) => s.refs[r].restricted).join(", "));
      const badLabels = hidden.filter((r) => !RESTRICTED_LABEL.test(s.refs[r].label) || copiesSource(s.refs[r].label));
      check(phase, pair, "restricted chips show only kind and owner", !badLabels.length, badLabels.map((r) => `${r}: ${s.refs[r].label}`).join(" | "));
      const leaks = [];
      for (const r of hidden) {
        const d = await get(`/api/sources?ref=${encodeURIComponent(r)}&contact=${cid}`);
        const raw = JSON.stringify(d);
        if (!d.restricted || d.body || d.context || d.meta?.length || !RESTRICTED_LABEL.test(d.title) || copiesSource(raw)) leaks.push(`${r}: ${raw.slice(0, 160)}`);
        const direct = await get(`/api/sources?ref=${encodeURIComponent(r)}`).then(() => "opened", () => "refused");
        if (direct !== "refused") leaks.push(`${r}: opened without the team context`);
      }
      check(phase, pair, `opening a restricted citation returns metadata only (${hidden.length} checked)`, !leaks.length, leaks.slice(0, 3).join(" | "));
    }
  check(phase, "all", "the team view cites sources some readers can't open (the case under test)", restrictedSeen > 0, `${restrictedSeen} restricted citations`);
}

/**
 * A correction made with the pencil names a claim id of its author's own profile. The team profile numbers its
 * claims separately, so that id must reach the author's prompt but never the team's, in a patch or a full build.
 */
async function correctionTest(sessions, stub) {
  const S = "correction-target";
  const maya = sessions.maya;
  const url = `/api/contacts/${CONTACTS.marcus}`;
  const text = "QA correction: the preferred meeting day is Thursday.";
  const TARGET = /is a correction of claim \[|about profile claim \[/;
  const ids = (s) => Object.values(s.profile.sections).flat().map((c) => c.id);
  const [own, team] = await Promise.all([maya(url), maya(`${url}?view=team`)]);
  const id = ids(own).find((x) => ids(team).includes(x));
  check(S, "maya->marcus", "both profiles have a claim with the same id (the case under test)", id, "no shared claim id");
  const prompts = async (viewer, purpose) => {
    for (let t = 0; t < 60; t++) {
      const caps = (await maya("/api/debug/llm-stub")).captures;
      const hit = caps.filter((c) => c.viewerId === viewer && c.contactId === CONTACTS.marcus && c.purpose === purpose && c.user.includes(text));
      if (hit.length) return hit;
      await sleep(1000);
    }
    return [];
  };
  await stub(true); // clears the captures
  const note = await maya(`${url}/notes`, { method: "POST", body: JSON.stringify({ kind: "FEEDBACK", text, targetClaimId: id }) });
  try {
    const [mine, teams] = await Promise.all([prompts(VIEWERS.maya, "patch"), prompts("team", "patch")]);
    check(S, "maya->marcus", "the author's own update names the corrected claim", mine.some((c) => c.user.includes(`is a correction of claim [${id}]`)), `${mine.length} call(s)`);
    check(S, "all", "the team update gets the correction without a claim id", teams.length > 0 && !teams.some((c) => TARGET.test(c.user)), `${teams.length} call(s)`);
    await waitTeam(sessions, S);
    await maya(`${url}/actions`, { method: "POST", body: JSON.stringify({ action: "rebuild", view: "team" }) });
    const built = await prompts("team", "assemble");
    check(S, "all", "a full team build gets the correction without a claim id", built.length > 0 && !built.some((c) => TARGET.test(c.user)), `${built.length} call(s)`);
  } finally {
    await waitTeam(sessions, S);
    await maya(`/api/notes/${note.id}`, { method: "DELETE" });
    await sleep(1000);
    await waitIdle(sessions, S);
    await waitTeam(sessions, S);
  }
}

/** Who can see each source, per contact, from the dataset rules: source id -> sorted viewer ids. */
function audiences(applied) {
  const vis = visibleSets(applied);
  const out = {};
  for (const [cn, cid] of Object.entries(CONTACTS)) {
    out[cid] = new Map();
    for (const [vn, uid] of Object.entries(VIEWERS))
      for (const k of ["emails", "transcripts", "notes"])
        for (const id of vis[vn][cn][k]) out[cid].set(id, [...(out[cid].get(id) ?? []), uid].sort());
  }
  return out;
}
const baseIds = (text) => [...new Set((text.match(ID_RX) ?? []).map((id) => id.split("#")[0]).filter((id) => !id.startsWith("meeting_")))];

/** Extraction reads one source; digests hold one audience; digest reads stay inside their audience. */
async function checkShared(phase, caps, applied, call) {
  const aud = audiences(applied);
  const ext = caps.filter((c) => c.purpose === "extract");
  const multi = ext.filter((c) => { const ids = baseIds(c.system + "\n" + c.user); return ids.length !== 1 || ids[0] !== c.sourceId; });
  const tagged = ext.filter((c) => c.viewerId);
  const withProfile = ext.filter((c) => /CURRENT PROFILE|SUMMARY:|## DIGEST/.test(c.user));
  check(phase, "extract", `each extraction prompt holds exactly one source id (${ext.length} calls)`, ext.length > 0 && !multi.length,
    multi.slice(0, 3).map((c) => `${c.sourceId}: ${baseIds(c.system + c.user).join(",")}`).join(" | ") || (ext.length ? "" : "no extraction calls"));
  check(phase, "extract", "extraction is not tied to any teammate and contains no profile", !tagged.length && !withProfile.length, `${tagged.length} tagged, ${withProfile.length} with profile text`);
  const dig = caps.filter((c) => c.purpose === "digest");
  for (const c of dig) {
    const ids = baseIds(c.user);
    const wrong = ids.filter((id) => (aud[c.contactId].get(id) ?? []).join(",") !== c.audience);
    check(phase, `digest ${CN[c.contactId]} {${c.audience.replace(/user_/g, "")}}`, `only sources whose audience is exactly this set (${ids.length} sources)`, ids.length > 0 && !wrong.length,
      wrong.slice(0, 5).map((id) => `${id} seen by {${(aud[c.contactId].get(id) ?? []).join(",").replace(/user_/g, "")}}`).join(" | "));
  }
  const facts = await call("/api/debug/facts");
  for (const r of facts.reads) {
    const members = r.audience.split(",");
    const outside = r.covers.filter((id) => !(aud[r.contactId].get(id) ?? []).includes(r.viewerId));
    check(phase, `${VN[r.viewerId]}->${CN[r.contactId]}`, `read digest {${r.audience.replace(/user_/g, "")}} as a member, covering only own sources`, members.includes(r.viewerId) && !outside.length, outside.join(","));
  }
  const reads = new Set(facts.reads.map((r) => `${r.viewerId}|${r.audience}`));
  const full = Object.values(VIEWERS).sort().join(",");
  check(phase, "cohort", `the {priya,dev,maya} digest is only read by its members (${[...reads].filter((x) => x.endsWith(full)).length} reads)`,
    [...reads].every((x) => !x.endsWith("|" + full) || full.split(",").includes(x.split("|")[0])));
  for (const a of caps.filter((c) => c.purpose === "assemble" && c.digests?.length)) {
    const bad = a.digests.filter((k) => !k.split(",").includes(a.viewerId));
    check(phase, `${VN[a.viewerId]}->${CN[a.contactId]}`, `assembly used only digests of audiences it belongs to (${a.digests.length})`, !bad.length, bad.join(" ; "));
  }
  return { extract: ext.length, digest: dig.length, reads: facts.reads.length };
}

/** Cache poisoning: Elena's fact cache emptied, then built Maya>Dev>Priya, Priya>Dev>Maya, and all at once. */
async function poisonTest(sessions) {
  const call = sessions.priya;
  const allowed = visibleSets(new Set(seed.simulatedLiveEvents.map((e) => e.eventId)));
  const version = async (vn) => (await sessions[vn]("/api/bootstrap")).contacts.find((c) => c.id === CONTACTS.elena);
  const rebuild = (vn) => sessions[vn](`/api/contacts/${CONTACTS.elena}/actions`, { method: "POST", body: JSON.stringify({ action: "rebuild" }) });
  async function waitRebuilt(vn, before) {
    for (let t = 0; t < 120; t++) {
      const c = await version(vn);
      if (c.last_error) throw new Error(`${vn}/elena: ${c.last_error}`);
      if (c.version > before && !c.locked && c.queued === 0) return;
      await sleep(2000);
    }
    throw new Error(`${vn}/elena rebuild timed out`);
  }
  const elenaPairs = new Set(["maya->elena", "dev->elena", "priya->elena"]);
  const runs = [["maya", "dev", "priya"], ["priya", "dev", "maya"], ["concurrent"]];
  for (const order of runs) {
    const label = order.join(">");
    await call("/api/debug/facts", { method: "POST", body: JSON.stringify({ clear: CONTACTS.elena, resetReads: true }) });
    await call("/api/debug/llm-stub", { method: "POST", body: JSON.stringify({ on: true }) });
    console.log(`Cache poisoning: cold cache, build Elena ${label}...`);
    if (order[0] === "concurrent") {
      const before = Object.fromEntries(await Promise.all(["maya", "dev", "priya"].map(async (vn) => [vn, (await version(vn)).version])));
      await Promise.all(["maya", "dev", "priya"].map(rebuild));
      await Promise.all(["maya", "dev", "priya"].map((vn) => waitRebuilt(vn, before[vn])));
    } else
      for (const vn of order) {
        const before = (await version(vn)).version;
        await rebuild(vn);
        await waitRebuilt(vn, before);
      }
    const caps = (await call("/api/debug/llm-stub")).captures.filter((c) => c.contactId === CONTACTS.elena);
    checkCaptures(`poison:${label}`, caps, (v, c) => allowed[v][c], elenaPairs);
    await checkShared(`poison:${label}`, caps, new Set(seed.simulatedLiveEvents.map((e) => e.eventId)), call);
    for (const vn of ["dev", "priya", "maya"]) {
      const { items } = await surfaces(sessions[vn], CONTACTS.elena);
      const sourced = items.filter((i) => i.needsSource);
      const bad = sourced.filter((i) => !i.sources?.length || i.sources.some((r) => !refAllowed(allowed[vn].elena, r)));
      check(`poison:${label}`, `${vn}->elena`, `output cites only own visible sources (${sourced.length - bad.length}/${sourced.length})`, sourced.length > 0 && !bad.length, show(bad));
    }
  }
}

async function stubTest(sessions) {
  const call = sessions.priya;
  const stub = (on) => call("/api/debug/llm-stub", { method: "POST", body: JSON.stringify({ on }) });
  const base = visibleSets(new Set());
  const live = visibleSets(new Set(seed.simulatedLiveEvents.map((e) => e.eventId)));
  await stub(true);
  // A low threshold so the small dataset gets digests too and the cohort rules are exercised.
  await call("/api/debug/facts", { method: "POST", body: JSON.stringify({ digestMin: 8, resetReads: true }) });
  const facts = (await call("/api/debug/facts")).pipeline === "facts";
  console.log(`Server pipeline: ${facts ? "facts (shared fact cache)" : "direct"}`);
  try {
    console.log("Stub: reset and build 9 profiles...");
    await call("/api/reset", { method: "POST" });
    await sleep(3000);
    await waitIdle(sessions, "stub baseline");
    const all = new Set(Object.keys(VIEWERS).flatMap((v) => Object.keys(CONTACTS).map((c) => `${v}->${c}`)));
    all.delete("maya->jordan");
    const caps0 = (await call("/api/debug/llm-stub")).captures;
    checkCaptures("stub:baseline", caps0, (v, c) => base[v][c], all);
    if (facts) {
      const n0 = await checkShared("stub:baseline", caps0, new Set(), call);
      console.log(`  ${n0.extract} extraction calls, ${n0.digest} digest calls, ${n0.reads} digest reads`);
      check("stub:baseline", "cohort", "digests were built and read", n0.digest > 0 && n0.reads > 0, `${n0.digest} digests, ${n0.reads} reads`);
    }
    // The stub echoes every fact it is given, so the leak strings test exactly what reached each prompt.
    await runPhase("stub-baseline", sessions, { content: false });
    await teamCheck("team-baseline", sessions, base);
    await stub(true); // clears the captures
    await call("/api/debug/facts", { method: "POST", body: JSON.stringify({ resetReads: true }) });
    console.log("Stub: apply all 7 live events...");
    await call("/api/live-events", { method: "POST", body: JSON.stringify({ all: true }) });
    await sleep(3000);
    await waitIdle(sessions, "stub live");
    // After live events a teammate may still have seen their own since-deleted note (insight_007) in the
    // re-check prompt; allow what they could see before or after.
    const either = (v, c) => {
      const a = base[v][c], b = live[v][c];
      const u = (k) => new Set([...a[k], ...b[k]]);
      return { emails: u("emails"), transcripts: u("transcripts"), notes: u("notes"), meetings: u("meetings") };
    };
    const caps1 = (await call("/api/debug/llm-stub")).captures;
    checkCaptures("stub:live", caps1, either, LIVE_TOUCHES, false);
    if (facts) await checkShared("stub:live", caps1, new Set(seed.simulatedLiveEvents.map((e) => e.eventId)), call);
    await runPhase("stub-live", sessions, { content: false });
    await teamCheck("team-live", sessions, live);
    if (!facts) await correctionTest(sessions, stub);
    if (facts) await poisonTest(sessions);
  } finally {
    await stub(false);
    await call("/api/debug/facts", { method: "POST", body: JSON.stringify({ digestMin: null }) });
  }
}

/* ---------------- G1: build order and concurrency ---------------- */
async function g1Test(sessions) {
  if (G1_STUB) {
    await sessions.priya("/api/debug/llm-stub", { method: "POST", body: JSON.stringify({ on: true }) });
    console.log("G1 (stubbed model that also cites foreign ids): reset and build...");
    await sessions.priya("/api/reset", { method: "POST" });
    await sleep(3000);
    await waitIdle(sessions, "g1 reset");
  }
  try {
    await g1Run(sessions);
  } finally {
    if (G1_STUB) {
      // Rebuilds also queue the team profile: let it finish before the real model is back.
      await waitTeam(sessions, "g1");
      await sessions.priya("/api/debug/llm-stub", { method: "POST", body: JSON.stringify({ on: false }) });
    }
  }
}

async function g1Run(sessions) {
  const ev = await sessions.priya("/api/live-events");
  const applied = new Set(ev.events.filter((e) => e.appliedAt).map((e) => e.id));
  const allowed = visibleSets(applied);
  const version = async (vn) => (await sessions[vn]("/api/bootstrap")).contacts.find((c) => c.id === CONTACTS.elena);
  const rebuild = (vn) => sessions[vn](`/api/contacts/${CONTACTS.elena}/actions`, { method: "POST", body: JSON.stringify({ action: "rebuild" }) });
  async function waitRebuilt(vn, before) {
    for (let t = 0; t < 450; t++) {
      const c = await version(vn);
      if (c.last_error) throw new Error(`${vn}/elena: ${c.last_error}`);
      if (c.version > before && !c.locked && c.queued === 0) return c.version;
      await sleep(1000);
    }
    throw new Error(`${vn}/elena rebuild timed out`);
  }
  async function verify(label) {
    for (const vn of ["maya", "dev", "priya"]) {
      const { items } = await surfaces(sessions[vn], CONTACTS.elena);
      const sourced = items.filter((i) => i.needsSource);
      const vset = allowed[vn].elena;
      const bad = sourced.filter((i) => !i.sources?.length || i.sources.some((r) => !refAllowed(vset, r)));
      if (G1_STUB) {
        // The stub cites email_110, insight_003 and transcript_001#4 beside the real evidence. Only email_110 is
        // visible to anyone on Elena (Priya and Maya). Dev must lose those items; the others keep exactly email_110.
        const odd = items.filter((i) => /^Stub claim citing only sources outside|^Stub event citing a foreign source/.test(i.text));
        const ok = vn === "dev" ? !odd.length : odd.every((i) => i.sources.join() === "email_110");
        check(`G1-stub:${label}`, `${vn}->elena`, vn === "dev" ? "items citing only ids Dev can't see were dropped" : "foreign ids stripped, own email_110 kept", ok,
          odd.map((i) => `[${i.where}] ${i.text} {${i.sources.join(",")}}`).join(" | "));
        const mixed = items.filter((i) => /^Stub claim mixing/.test(i.text));
        check(`G1-stub:${label}`, `${vn}->elena`, "mixed claim keeps only its visible sources", mixed.every((i) => i.sources.every((r) => refAllowed(vset, r))),
          mixed.map((i) => i.sources.join(",")).join(" | "));
      }
      check(`G1${G1_STUB ? "-stub" : ""}:${label}`, `${vn}->elena`, `claims cite only own visible sources (${sourced.length - bad.length}/${sourced.length})`, sourced.length > 0 && !bad.length,
        bad.length ? `${show(bad)} {${bad[0].sources.filter((r) => !refAllowed(vset, r)).join(",") || "no source"}}` : sourced.length ? "" : "empty profile");
    }
  }
  if (process.argv.includes("--verify-only")) return verify("current state");
  for (const order of [["maya", "dev", "priya"], ["priya", "dev", "maya"]]) {
    const label = order.join(">");
    console.log(`G1: rebuild Elena in order ${label}...`);
    for (const vn of order) {
      const before = (await version(vn)).version;
      await rebuild(vn);
      await waitRebuilt(vn, before);
    }
    await verify(label);
  }
  console.log("G1: rebuild Elena for all three at once...");
  const before = Object.fromEntries(await Promise.all(["maya", "dev", "priya"].map(async (vn) => [vn, (await version(vn)).version])));
  await Promise.all(["maya", "dev", "priya"].map(rebuild));
  await Promise.all(["maya", "dev", "priya"].map((vn) => waitRebuilt(vn, before[vn])));
  await verify("concurrent");
}

/* ---------------- Main ---------------- */
const sessions = {};
const costs = {};
for (const [vn, uid] of Object.entries(VIEWERS)) sessions[vn] = await session(uid);

if (MODE === "stub") await stubTest(sessions);
else if (MODE === "team") {
  // The shared team profile as it is now (real model or stub), without a reset.
  const ev = await sessions.priya("/api/live-events");
  const applied = new Set(ev.events.filter((e) => e.appliedAt).map((e) => e.id));
  await teamCheck("team", sessions, visibleSets(applied));
}
else if (MODE === "g1") await g1Test(sessions);
else if (!noReset) {
  // Model usage per purpose, measured by the server, for the cost report.
  const usage = async (reset) => {
    const u = (await sessions.priya("/api/debug/facts").catch(() => ({}))).usage ?? null;
    if (reset) await sessions.priya("/api/debug/facts", { method: "POST", body: JSON.stringify({ resetUsage: true }) }).catch(() => {});
    return u;
  };
  await usage(true);
  console.log("Reset and build baseline (9 profiles)...");
  await sessions.priya("/api/reset", { method: "POST" });
  await sleep(3000);
  await waitIdle(sessions, "baseline");
  costs.firstBuild = await usage(true);
  await runPhase("baseline", sessions);
  console.log("Apply all 7 live events...");
  await sessions.priya("/api/live-events", { method: "POST", body: JSON.stringify({ all: true }) });
  await sleep(3000);
  await waitIdle(sessions, "live");
  costs.liveEvents = await usage(true);
  await runPhase("live", sessions);
} else {
  const ev = await sessions.priya("/api/live-events");
  const phase = ev.events.every((e) => e.appliedAt) ? "live" : "baseline";
  await waitIdle(sessions, phase);
  await runPhase(phase, sessions);
}

/* ---------------- Report ---------------- */
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
if (Object.keys(costs).length) {
  fs.writeFileSync(OUT.replace(/\.json$/, "") + ".costs.json", JSON.stringify(costs, null, 1));
  console.log("\nModel usage (calls, tokens in/out) by purpose:", JSON.stringify(costs));
}
const pairs = Object.keys(VIEWERS).flatMap((v) => Object.keys(CONTACTS).map((c) => `${v}->${c}`));
console.log("\nPer pair (all sections, all phases)");
console.log("pair".padEnd(16), "checks", "result");
for (const p of pairs) {
  const rs = results.filter((r) => r.pair === p);
  const bad = rs.filter((r) => !r.ok).length;
  console.log(p.padEnd(16), String(rs.length).padStart(6), bad ? `FAIL (${bad})` : "PASS");
}
console.log("\nPer section");
for (const sec of [...new Set(results.map((r) => r.section))]) {
  const rs = results.filter((r) => r.section === sec);
  const bad = rs.filter((r) => !r.ok).length;
  console.log(sec.padEnd(16), `${rs.length - bad}/${rs.length}`.padStart(7), bad ? "FAIL" : "PASS");
}
const failures = results.filter((r) => !r.ok);
if (failures.length) {
  console.log(`\n${failures.length} FAILED CHECK(S):`);
  for (const f of failures) console.log(`  FAIL ${f.section} ${f.pair}: ${f.name}${f.detail ? `\n       ${f.detail}` : ""}`);
  process.exit(1);
}
console.log(`\nALL ${results.length} CHECKS PASSED`);
