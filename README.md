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
| `OPENROUTER_MODEL` | no | Default `nvidia/nemotron-3.5-super-vl:free`. Avoid `openrouter/free` as the primary: it can route to 1–2B models. |
| `OPENROUTER_FALLBACK_MODELS` | no | Comma-separated models OpenRouter tries if the primary is overloaded. |
| `GEMINI_API_KEY` | no | Google AI Studio key. When set, Gemini answers first and OpenRouter is the automatic backup. |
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
5. **Switch teammate.** Sign out (bottom left) and sign in as Dev or Maya. Each teammate sees only the sources they were part of (on the email, at the meeting, or author of the note); statements marked *Confidential* appear only for them.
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

- **Per-contact lease lock** (`profiles.lock_token/lock_until`, atomic `UPDATE … WHERE lock_until < now()`): only one worker updates a contact at a time, across serverless instances. Crashed workers' leases expire after 4 minutes, and orphaned `processing` changes are re-queued.
- **Queue, not fire-and-forget.** Every mutation writes a `changes` row first. Work is kicked with `after()`, and any later page load or poll re-kicks it if something is still pending, so a killed function cannot lose an update.
- **Failure never breaks a profile.** Provider 429/5xx/timeouts retry with backoff. Malformed JSON gets one repair turn and lenient schema coercion. If it still fails, the previous version stays live, the changes are marked *failed* with the reason, and the UI offers **Retry**. Failed builds are not retried automatically, which protects free-tier rate limits.
- **Optimistic save.** The new profile is written only while the lock token still matches. Every version is kept in `profile_versions` with its diff and trigger.

## Shared profile, private sources (stretch goal)

The profile is shared. The raw sources are not:

- An email is readable by the teammates on it (From, To or Cc) and by whoever's mailbox it was synced from (`email_mailboxes`). A copy synced only from Priya's mailbox is still readable by Dev if Dev was copied.
- A note is readable only by its author.
- A transcript is readable only by internal attendees.

Sources you can't open are not listed at all, and others' notes and activity rows from conversations you weren't in are hidden.

**Confidential claims.** The model weighs who was in each conversation (From/To/Cc, meeting invitees) and marks a claim `confidential` when it was said in confidence, is about one of our own teammates (e.g. "keep Priya off the technical calls", told to Dev alone), or would hurt someone if forwarded. The server then drops confidential claims for any viewer who can't open at least one of their sources, and removes their entries from History (the version summary becomes a neutral "Profile updated."). Ordinary business facts from a one-to-one email (a confirmed date, a budget) stay shared. The model is told never to put confidential content in the summary.

**Known gap:** this relies on the model flagging confidentiality; a missed flag means a sensitive paraphrase is shared. A stricter variant would default every claim backed only by single-mailbox sources to restricted.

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
