# Contact Profile Agent

A CRM side panel that turns a contact's emails, meeting transcripts and teammate notes into a structured, cited profile a salesperson can read in two minutes before a call, and keeps it current as new activity arrives.

- **Stack:** Next.js 16 (App Router, TypeScript, Tailwind v4), Postgres (Neon in production, embedded PGlite locally), OpenRouter for the model.
- **Deploying:** see [DEPLOY.md](DEPLOY.md) for step-by-step instructions (GitHub → Vercel → Neon → OpenRouter).

---

## Run locally

Requirements: Node.js 20+.

```bash
npm install
cp .env.example .env      # then paste your OpenRouter key into OPENROUTER_API_KEY
npm run dev               # http://localhost:3000
```

No database setup is needed locally. With `DATABASE_URL` empty, the app starts an embedded Postgres (PGlite) in `./.data` and loads `data/seed.json` on first request. Delete `.data/` (or use **Reset** in the sidebar) to start over.

### Environment

| Variable | Required | Purpose |
|---|---|---|
| `OPENROUTER_API_KEY` | yes | Free key from https://openrouter.ai/keys |
| `OPENROUTER_BASE_URL` | no | Any OpenAI-compatible endpoint. Default `https://openrouter.ai/api/v1`. Point it at Ollama (`http://localhost:11434/v1`), Groq, etc. to swap providers. |
| `OPENROUTER_MODEL` | no | Recommended `z-ai/glm-5.3:free`, with `nvidia/nemotron-3.5-super-vl:free` in `OPENROUTER_FALLBACK_MODELS`; on the seed data GLM-5.3 returned every section, label and calendar entry. Avoid `openrouter/free` as the primary: it can route to 1–2B models. |
| `OPENROUTER_FALLBACK_MODELS` | no | Comma-separated models OpenRouter tries if the primary is overloaded. |
| `GEMINI_API_KEY` | no | Google AI Studio key. When set, Gemini is the automatic backup when OpenRouter fails or runs out of quota. |
| `LLM_PRIMARY` | no | `openrouter` (default) or `gemini`: which provider answers first. |
| `GEMINI_MODEL` / `GEMINI_FALLBACK_MODELS` | no | Main Gemini model (default `gemini-3.8-flash`) and the ones tried when it is overloaded or out of quota. |
| `GEMINI_REASONING` | no | Gemini thinking effort, `low` by default. |
| `OPENROUTER_REASONING_TOKENS` | no | Cap on reasoning-model "thinking" tokens (default 1500; `0` disables). Without a cap, free reasoning models can spend the whole budget thinking and return nothing. |
| `DATABASE_URL` | prod only | Postgres connection string. Set automatically by the Vercel ↔ Neon integration. |
| `DEMO_PASSWORD` | prod | Shared sign-in password. Empty locally means you sign in by picking a teammate. |
| `SESSION_SECRET` | prod | Signs the session cookie (HMAC). |

---

## Demo script (about 5 minutes)

1. **Open Marcus Vance.** The first visit builds the profile from the full history in one model call (~12k input tokens). The Activity panel shows how many emails, transcript lines and notes were read, and how many automated emails were filtered.
2. **Trace a claim.** Click any source chip (the small mail, mic or note tag under a claim). The right panel shows the cleaned email, the transcript lines around the quote (with a note on whether the speaker label is verified), or the note.
3. **Correct the agent.** Hover a claim, click the pencil, and type a correction (for example: *"He handed InfoSec back to the new CISO, this is outdated"*). The profile updates in place, usually in 10–30 seconds on free models. The changed claim is marked, and the Activity panel shows a before/after diff with the token cost. Corrections outrank emails and transcripts.
4. **Replay live CRM activity.** Open **Incoming activity** in the sidebar and sync items one by one, or **Sync all**:
   - *Dev deleted a note* (the rumour that Elena might leave): handled by rules with no model call. Claims that relied only on that note disappear.
   - *Email from Marcus* and *Priya edited a note*, two minutes apart: coalesced into one model call and one new version.
   - *Automatic reply from Elena*: filtered without a model call, with no profile churn.
   - *Maya added a correction* (Epic, not Oracle): applied over older evidence.
   - *Meeting recorded* with Jordan: adds the Austin move and timezone change, the $120K Q1 budget and the no-third-party-JS constraint.
5. **Switch teammate.** Sign out (bottom left) and sign in as Dev or Maya. Each teammate gets their own profile built only from the emails in their mailbox, meetings they attended and their own notes. Maya has no shared activity with Jordan, so her Jordan profile is empty.
6. **Log activity** to paste any email or a `Speaker: text` transcript. **Reset** restores the seed data.

---

## Architecture

```
seed.json / live events / UI
        │
        ▼
 ┌──────────────┐   clean + classify once   ┌─────────────────────────┐
 │ Ingestion    │ ────────────────────────► │ Postgres                │
 │ (mutations)  │   emails.clean_text,      │ emails, mailboxes,      │
 └──────┬───────┘   emails.noise            │ transcripts, insights   │
        │ enqueue                           │ changes (queue)         │
        ▼                                   │ profiles (current JSON) │
 ┌──────────────┐  after() / next poll      │ profile_versions (log)  │
 │ changes      │ ─────────────┐            └─────────────────────────┘
 └──────────────┘              ▼
                    ┌─────────────────────┐
                    │ Agent worker        │  per-contact lease lock
                    │ 1. rules (deletes,  │  debounce + coalesce burst
                    │    noise) – no LLM  │
                    │ 2. patch: profile + │  one small LLM call
                    │    new evidence only│
                    │ 3. validate + save  │  new version or keep old
                    └─────────────────────┘
```

- `lib/clean.ts`: deterministic email cleaning (cuts Gmail/Outlook quoted history, `CAUTION`/`[EXTERNAL]` banners, legal footers, mobile signatures) and noise classification (auto-replies, calendar notifications, GitHub/Docs/DocuSign/service-desk/billing/newsletter senders).
- `lib/evidence.ts`: renders a contact's evidence as compact, citation-tagged text. Every line carries an id (`email_041`, `transcript_006#7`, `insight_003`) and a role label (*THE CONTACT*, *Northstar colleague*, *our teammate*, *unidentified speaker*).
- `lib/prompts.ts`: grounding, attribution and precedence rules shared by the full-build and patch prompts.
- `lib/agent.ts`: the worker (locking, queue, full build, incremental patch, validation, versioning).
- `lib/llm.ts`: provider adapter (OpenAI-compatible `fetch`), with timeouts, retries, JSON extraction and one repair turn.
- `app/api/*`: REST endpoints used by the UI. `components/*`: the UI.

### Profile shape

Each section (`role`, `relationships`, `goals`, `concerns`, `communication`, `personal`, `changes`, `openQuestions`) is a list of claims:

```ts
{ id: "c12", text, sources: ["email_041", "transcript_006#7"], basis: "contact" | "colleague" | "teammate" | "correction",
  confidence: "high" | "medium" | "low", asOf: "2026-12-04", person?: "Rachel Cho", updatedIn: 4 }
```

Stable claim ids let patches target exact claims, let corrections attach to a claim, and let the UI show what changed.

---

## Keeping token cost low

| Situation | What happens | Model tokens |
|---|---|---|
| First view of a contact | One call over cleaned, de-duplicated history. Quoted chains, banners and footers are stripped at ingestion; automated mail is excluded. Marcus: 66 emails + 53 transcript lines + 5 notes ≈ 12k input tokens. | 1 call |
| New email / transcript / note | **Patch** call: current profile (compact, ~1–2k tokens) + only the new evidence. History is never re-sent. | 1 small call |
| Several events back to back | Debounced and coalesced per contact: all queued changes go into one patch. | 1 call total |
| Auto-reply, calendar, notification | Classified at ingestion, recorded as *filtered*. | 0 |
| Note deleted | Rules: drop the citation; drop claims left with no sources. | 0 |
| Patch finds nothing worth changing | Changes marked *reviewed*, no new version. | 1 small call |

Every call's tokens, model and duration are stored on the version and shown in the Activity panel, so cost is visible per contact. A full **Rebuild** is available from the ⋯ menu if a profile ever drifts.

---

## Accuracy and grounding

- **Citations are enforced in code, not just asked for.** After every call, each cited id is checked against the evidence that exists for that contact. Unknown ids are dropped, and any claim (other than an open question) left without a valid source is discarded.
- **Who said it.** Senders are labelled relative to the contact (the contact / their colleague / our teammate), so "Rachel said they're a GCP shop" is not recorded as Marcus's view. Claims carry a `basis`, shown as *Said by Marcus*, *From their team*, *From our team* or *Team correction*.
- **Unverified speakers.** Transcript labels such as `Marcus`, `Speaker 2` and `MHS-ConfRoom-3B` are tagged as *label matches the contact; unverified* or *unidentified speaker*. The prompt forbids attributing unidentified lines to the contact, and the source viewer shows the same caveat.
- **Multi-mailbox copies.** One `rfcMessageId` is one email, stored once. Mailbox copies live in `email_mailboxes`, so three copies never count as three confirmations.
- **Contradictions and time.** Precedence: team corrections > team notes > the contact's newest first-hand statements > older statements > what others said. A newer first-hand statement beats an older note (for example, the CISO email beats the interim-InfoSec note). Superseded facts leave the main sections and are kept in **What has changed** (GCP → Azure, June 2026).
- **Speculation.** Rumours (for example "might be leaving") are never stated as fact. At most they appear as an unverified open question, and they disappear when the note is deleted.
- **No padding.** Empty sections stay empty with a neutral message. One-off events (a conference, an OOO) are not turned into traits.

## Reliability

- **Per-profile lease lock** (`viewer_profiles.lock_token/lock_until`, atomic `UPDATE … WHERE lock_until < now()`): only one worker updates a (contact, teammate) profile at a time, across serverless instances. Crashed workers' leases expire after 4 minutes, and orphaned `processing` changes are re-queued.
- **Queue, not fire-and-forget.** Every mutation writes a `viewer_changes` row for each teammate who can see it first. Work is kicked with `after()`, and any later page load or poll re-kicks it if something is still pending, so a killed function cannot lose an update.
- **Failure never breaks a profile.** Provider 429/5xx/timeouts retry with backoff. Malformed JSON gets one repair turn and lenient schema coercion. If it still fails, the previous version stays live, the changes are marked *failed* with the reason, and the UI offers **Retry**. Failed builds are not retried automatically, which protects free-tier rate limits.
- **Optimistic save.** The new profile is written only while the lock token still matches. Every version is kept in `viewer_profile_versions` with its diff and trigger.

## One profile per teammate (isolation)

Every teammate gets their own profile of each contact, generated only from what they can see. Nine profiles in the demo (3 teammates x 3 contacts).

- **Visibility rules** live in one module, `lib/visibility.ts`:
  - Email: the teammate has a mailbox copy of that message (`email_mailboxes`) and it is linked to the contact. Checked per message, never per thread.
  - Meeting and transcript: the teammate is an internal attendee.
  - Note: `canViewInsight(viewer, insight)`, author-only today. Edits and deletes use the same rule.
- **One gate.** `getVisibleContext(viewerId, contactId)` returns the only emails, transcripts and notes the model may see. `buildEvidence` and `validRefs` call it, so the full build, incremental updates, rebuilds, citation checks and the source viewer all filter *before* a prompt exists.
- **Storage per pair.** `viewer_profiles`, `viewer_profile_versions` and `viewer_changes` are keyed by (contact, viewer). An incremental update patches that teammate's own previous profile with their own new evidence.
- **Provenance.** After generation every claim, event and summary citation is re-validated against the teammate's visible set; anything without a visible source is dropped before it is stored.
- **Per-viewer surfaces.** Summary, update banner, History, calendar and the Incoming list are all read from the teammate's own data. There is no masking and no "private" placeholder: a profile never contains anything its reader can't see.
- **Fan-out.** A new email queues work only for teammates who have it in their mailbox, a transcript only for attendees, a note only per `canViewInsight`. Other profiles are not touched. Deleting a note purges it and re-checks only the profiles that used it.
- **Empty state.** With no shared activity (Maya and Jordan) the profile is "No shared activity yet", with no model call and no History.
- **Cache.** Each profile stores a hash of its visible source ids and versions; it is regenerated only when that hash changes.

**Tests:** `node scripts/qa-isolation.mjs` (local dev server) resets, builds all nine profiles, applies the seven live events and fails loudly on any violation: provenance, visible email counts, must-not and must-have strings, live-event fan-out, stale or duplicate claims.

### Shared fact cache (cost without weaker isolation)

Per-teammate profiles would otherwise re-read the same email once per teammate. Instead (`lib/facts.ts`, default; `PROFILE_PIPELINE=direct` restores the one-prompt build):

1. **Extract once per source.** `ensureFacts` → `extractOne` reads ONE email, transcript or note (`renderEvidence` with a single id) and caches its facts in `source_facts`, keyed by source version. Facts cite only that source's own ids. Sources of up to 400 characters are stored verbatim as one fact, with no call. No access list is stored on a fact.
2. **Filter first, then assemble.** `assemblyInput` asks `getVisibleContext` for the viewer's sources, keeps only their facts, and only then merges them into the build prompt (`assemblePrompt`). Every citation still passes `enforceProvenance`.
3. **Audience cohorts.** `sourceAudiences` (`lib/visibility.ts`) computes who can see each source with the same gate. Sources with the same exact audience form a cohort; once a cohort's older facts pass `DIGEST_MIN_FACTS` (60) they are merged once into a `cohort_digests` row keyed by that audience. A digest is read only by a member of its audience, only while every covered source is still in that cohort unchanged; the newest 6 sources and the viewer's own notes always go in raw.
4. **Updates without the model when nothing is new.** A new source's facts that only repeat an existing claim or event just add their source (`nearDuplicate` in `lib/agent.ts`: same point, no new number or date, no "no longer / moved / ended…" word). The model sees only the remaining facts, and the profile in compact form (full text only for the claims it must re-check).
5. **Cheaper extraction.** Extraction runs with no reasoning budget and can use its own model (`OPENROUTER_EXTRACT_MODEL`, `GEMINI_EXTRACT_MODEL`).
6. **Deletion.** Editing or deleting a note calls `forgetSource`: its facts and every digest that covered it are removed; profiles that cited it are re-checked as before, and History stays redacted.

Tests: `node scripts/qa-isolation.mjs --stub` also checks that each extraction prompt holds exactly one source, that each digest covers only its audience's sources and is read only by its members, and builds Elena from a cold cache in both orders and concurrently ("cache poisoning"). `node scripts/cost-report.mjs before.costs.json after.costs.json` prints the before/after table from two real runs.

**Source highlighting.** When a source opens, the sentences that best match the statement (shared key words and numbers) are highlighted and scrolled into view. It is deterministic and needs no model call.

**Ordering.** Each claim carries `urgency` (`high` for a deadline within ~30 days, an ultimatum or an active blocker). Sections list urgent claims first, then newest first.

---

## Trade-offs and what I'd change at scale

- **Patch vs. periodic rebuild.** Patches are cheap but can drift over hundreds of updates. I'd add a scheduled low-priority rebuild (for example weekly, or after N patches) and compare it against the patched version as an automatic quality check.
- **Full-history first build.** This is fine at ~12k tokens. For contacts with years of history I'd switch the first build to map-reduce over threads (per-thread extraction cached by `rfcMessageId`, then a merge step), so no single prompt grows unbounded.
- **Worker model.** `after()` + polling is enough for a demo on Vercel. In production I'd use a durable queue (Vercel Queues, SQS or Postgres `SKIP LOCKED`) with per-contact concurrency 1 and dead-lettering.
- **Noise classifier.** It is rule-based on purpose (free, predictable). A tiny model could catch edge cases (for example vendor marketing from a human sender).
- **Free models.** Free providers are often overloaded (shared upstream rate limits), and free accounts are limited to about 50 requests a day. The app tolerates this with fallback models, retries, and "keep the last good profile". With the default Nemotron model, measured costs on the seed data were: full builds of 3.4k–14.6k input tokens (40–70 s), and incremental updates of 2.7k–3.7k input tokens each. Pin a paid model in `OPENROUTER_MODEL` for consistent latency.
- **Code-enforced guardrails over prompt-only rules.** Real-model testing showed models sometimes ignore instructions, so the important rules are also enforced after the call: citation validation, downgrading "said by the contact" claims backed only by unverified speakers to *Unconfirmed*, and stripping ids or metadata copied into claim text. Sensitive personal data (health and similar) is excluded by the prompt. A deterministic filter would be the next step.
- **Evaluation.** Next step: a fixture-based eval for each seed quirk (GCP → Azure, rumour deletion, OOO noise, unverified speakers), asserting on claims and citations.
