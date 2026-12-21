# Shared fact cache (experimental, off by default)

With per-teammate profiles the same email is read once per teammate. `PROFILE_PIPELINE=facts` switches to a prototype that reads each source once and shares the result without weakening isolation (`lib/facts.ts`):

1. **Extract once per source.** `ensureFacts` → `extractOne` reads ONE email, transcript or note and caches its facts in `source_facts`, keyed by source version. Facts cite only that source's ids; sources under 400 characters are stored verbatim with no call. No access list is stored on a fact.
2. **Filter first, then assemble.** `assemblyInput` asks `getVisibleContext` for the viewer's sources, keeps only their facts, and only then merges them into the build prompt. Every citation still passes the provenance check.
3. **Audience cohorts.** `sourceAudiences` computes who can see each source with the same gate. Sources with the same exact audience form a cohort whose older facts can be merged once into a `cohort_digests` row keyed by that audience, read only by its members.
4. **Updates without the model when nothing is new.** Facts that only repeat an existing claim just add their source; the model sees only the rest.
5. **Deletion.** Editing or deleting a note removes its facts and every digest that used it.

Status: the stubbed isolation suite passes on it (one source per extraction prompt, digests stay inside their audience, cold-cache builds in any order), but it has not yet been validated end to end with a real model. In this dataset it makes the first build *more* expensive in calls (about 47 extractions + 8 assemblies vs 8 builds); it pays off with many teammates per contact and with frequent rebuilds.

Tests: with `PROFILE_PIPELINE=facts` set for the dev server, `npm test` also checks that each extraction prompt holds exactly one source, that each digest covers only its audience's sources and is read only by its members, and builds Elena from a cold cache in both orders and concurrently ("cache poisoning"). `node scripts/cost-report.mjs before.costs.json after.costs.json` prints a before/after cost table from two real runs.
