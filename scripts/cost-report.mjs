// Before/after model cost of profile building.
//
//   node scripts/cost-report.mjs <before.costs.json> <after.costs.json>
//
// Each costs file is written by `node scripts/qa-isolation.mjs` (full mode, real model): model
// calls and tokens per purpose for the first build of all 9 profiles and for the 7 live events.
// Run it once with PROFILE_PIPELINE=direct (before) and once with the default fact pipeline (after).
//
// The 10-teammate contact is simulated: it applies the per-call costs measured in those two runs
// to a synthetic contact (sizes below), because the dataset only has 3 teammates.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [beforeFile, afterFile] = process.argv.slice(2);
if (!beforeFile || !afterFile) {
  console.error("usage: node scripts/cost-report.mjs <before.costs.json> <after.costs.json>");
  process.exit(1);
}
const before = JSON.parse(fs.readFileSync(beforeFile, "utf8"));
const after = JSON.parse(fs.readFileSync(afterFile, "utf8"));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "seed.json"), "utf8"));

const sum = (u) => Object.values(u ?? {}).reduce((a, p) => ({ calls: a.calls + p.calls, tin: a.tin + p.tokensIn, tout: a.tout + p.tokensOut }), { calls: 0, tin: 0, tout: 0 });
const avg = (u, k) => (u?.[k]?.calls ? { tin: u[k].tokensIn / u[k].calls, tout: u[k].tokensOut / u[k].calls, calls: u[k].calls } : null);
const n = (x) => Math.round(x).toLocaleString("en-US");
const pct = (b, a) => (b ? `${a <= b ? "-" : "+"}${Math.abs(Math.round((100 * (a - b)) / b))}%` : "");

function row(label, b, a) {
  console.log(
    label.padEnd(30),
    `${n(b.calls)}`.padStart(6), `${n(a.calls)}`.padStart(6), pct(b.calls, a.calls).padStart(6), " ",
    `${n(b.tin)}`.padStart(9), `${n(a.tin)}`.padStart(9), pct(b.tin, a.tin).padStart(6), " ",
    `${n(b.tout)}`.padStart(8), `${n(a.tout)}`.padStart(8), pct(b.tout, a.tout).padStart(6),
  );
}

console.log("".padEnd(30), "calls".padStart(20), "   ", "tokens in".padStart(26), "  ", "tokens out".padStart(24));
console.log("".padEnd(30), "before".padStart(6), "after".padStart(6), "".padStart(6), " ", "before".padStart(9), "after".padStart(9), "".padStart(6), " ", "before".padStart(8), "after".padStart(8));
row("First build, 9 profiles", sum(before.firstBuild), sum(after.firstBuild));
row("7 live events", sum(before.liveEvents), sum(after.liveEvents));

/* ---------------- Simulated contact with 10 teammates ---------------- */
// Unit costs, measured.
const B = { build: avg(before.firstBuild, "assemble"), update: avg(before.liveEvents, "patch") };
const A = {
  extract: avg(after.firstBuild, "extract"),
  digest: avg(after.firstBuild, "digest"),
  assemble: avg(after.firstBuild, "assemble"),
  patch: avg(after.liveEvents, "patch") ?? avg(after.firstBuild, "patch"),
};
// Visible sources per profile in the dataset (emails + transcripts + notes), to turn a build's
// input into "system prompt + tokens per visible source".
const SYS_BUILD = 2600; // system prompt of a build (RULES + SECTIONS + OUTPUT), ~9.4k characters
// Visible emails of the 8 built profiles (the gate's counts, see EXPECTED_EMAILS in qa-isolation.mjs),
// plus their meetings and notes (about 2 each). Used only to spread a build's input over its sources.
const pairsSources = 47 + 26 + 15 + 64 + 4 + 14 + 39 + 36 + 8 * 2;
const rawPerSource = ((B.build.tin - SYS_BUILD) * 8) / pairsSources;
const factPerSource = ((A.assemble.tin - SYS_BUILD) * 8) / pairsSources;
const sources = seed.emails.length + seed.meetingTranscripts.length + seed.contactInsights.length;
const extractShare = A.extract.calls / sources; // the rest are short enough to be their own fact

// Synthetic contact: 10 teammates; 100 emails (30 seen by all 10, 40 by 4, 30 by 2), 6 meetings with 5 of us, 10 notes.
const T = 10;
const visiblePerTeammate = 30 + (40 * 4) / T + (30 * 2) / T + (6 * 5) / T + 1;
const sim = { sources: 100 + 6 + 10 };
const simBefore = { calls: T, tin: T * (SYS_BUILD + visiblePerTeammate * rawPerSource), tout: T * B.build.tout };
const extractCalls = Math.round(sim.sources * extractShare);
// One digest: the 30 team-wide emails (the only cohort past the threshold), minus the newest 6.
const digestFacts = 24 * (factPerSource / 40);
const digestIn = digestFacts * 40 + 400;
const digestOut = A.digest ? digestIn * (A.digest.tout / A.digest.tin) : digestIn * 0.5;
const assembleIn = SYS_BUILD + (visiblePerTeammate - 24) * factPerSource + digestOut;
const simAfter = {
  calls: extractCalls + 1 + T,
  tin: extractCalls * A.extract.tin + digestIn + T * assembleIn,
  tout: extractCalls * A.extract.tout + digestOut + T * A.assemble.tout,
};
row("Simulated: 10-teammate build", simBefore, simAfter);
// 7 new emails, each seen by 4 teammates: before, one update per teammate; after, one extraction
// per email and an update only for the share of teammates that needed the model in the real run.
const touched = 7 * 4;
const modelShare = A.patch && B.update ? A.patch.calls / B.update.calls : 1;
const simLiveB = { calls: touched, tin: touched * B.update.tin, tout: touched * B.update.tout };
const simLiveA = {
  calls: 7 + Math.round(touched * modelShare),
  tin: 7 * A.extract.tin + touched * modelShare * (A.patch?.tin ?? 0),
  tout: 7 * A.extract.tout + touched * modelShare * (A.patch?.tout ?? 0),
};
row("Simulated: 10-teammate, 7 emails", simLiveB, simLiveA);

console.log("\nPer call (measured):");
for (const [k, v] of Object.entries({ "before build": B.build, "before update": B.update, ...Object.fromEntries(Object.entries(A).map(([k, v]) => [`after ${k}`, v])) }))
  if (v) console.log(`  ${k.padEnd(16)} ${String(v.calls).padStart(3)} calls  ${n(v.tin).padStart(7)} in  ${n(v.tout).padStart(6)} out`);
console.log(`\nSimulation inputs: ${n(rawPerSource)} raw tokens vs ${n(factPerSource)} fact tokens per visible source; ${Math.round(extractShare * 100)}% of sources need an extraction call.`);
