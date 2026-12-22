# Contact Profile Agent

A CRM side panel that turns a contact's emails, meeting transcripts and notes into a structured, cited profile a salesperson can read in two minutes before a call, and keeps it current as new activity arrives. Every teammate gets their own profile of each contact, built only from what they are allowed to see: the emails in their own mailbox, the meetings they attended and their own notes.

**Highlights**

- **Per-teammate isolation, enforced in code.** One visibility gate filters sources before any prompt exists, and every citation is checked again after the model answers. A teammate's own profile (the default view) can't contain anything they can't open.
- **A shared Team view without leaking raw text (stretch goal).** One profile per contact from everyone's sources; citations you can't open show only kind, date and owner, and code removes any wording copied from a source. It protects the text of a private source, not the facts in it (see the trade-off below).
- **Citations checked after every model call.** Unknown or invisible source ids are dropped, and claims left without a source are discarded.
- **Near-zero model calls for noise and deletes.** Auto-replies, notifications and note deletions are handled by rules; new activity is a small patch, never a rebuild.
- **Never a broken profile.** Queue plus per-profile lease locks, retries, a fallback chain of models, and the last good version stays live if everything fails.
- **Tested against leaks.** A stub model that deliberately cites other teammates' sources runs the full isolation suite with no model quota (`npm test`).

![Call brief for Marcus Vance](docs/images/profile.jpg)
![Source drawer with the supporting sentence highlighted](docs/images/source-drawer.jpg)

- **Live demo:** https://contact-profile-agent.vercel.app (sign-in password shared separately). The personal profiles are pre-built, so browsing them costs no model calls; the first time a contact's Team view is opened it is built with one call. Replaying live events and corrections do use the model (free tier, about 50 requests a day, so updates can take a minute).
- **Stack:** Next.js 16 (App Router, TypeScript, Tailwind v4), Postgres (Neon in production, embedded PGlite locally), OpenRouter for the model (`z-ai/glm-5.3:free`, with Nemotron and Gemma as fallbacks) and Google Gemini as the automatic backup.
- **Deploying:** see [DEPLOY.md](DEPLOY.md) for step-by-step instructions (GitHub → Vercel → Neon → OpenRouter).

---

## Run locally

Requirements: Node.js 20+.

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run dev               # http://localhost:3000
```

Then paste an OpenRouter key, a Gemini key, or both into `.env` (either one alone is enough).

No database setup is needed locally. With `DATABASE_URL` empty, the app starts an embedded Postgres (PGlite) in `./.data` and loads `data/seed.json` (the provided `contact-profile-seed-data.json`, unchanged) on first request. Delete `.data/` (or use **Reset** in the sidebar) to start over.

### Environment

| Variable | Required | Purpose |
|---|---|---|
| `OPENROUTER_API_KEY` | one of the two keys | Free key from https://openrouter.ai/keys |
| `OPENROUTER_BASE_URL` | no | Any OpenAI-compatible endpoint. Default `https://openrouter.ai/api/v1`. Point it at Ollama (`http://localhost:11434/v1`), Groq, etc. to swap providers. |
| `OPENROUTER_MODEL` | no | Recommended `z-ai/glm-5.3:free`, with `nvidia/nemotron-3.5-super-vl:free` in `OPENROUTER_FALLBACK_MODELS`; on the seed data GLM-5.3 returned every section, label and calendar entry. Avoid `openrouter/free` as the primary: it can route to 1–2B models. |
| `OPENROUTER_FALLBACK_MODELS` | no | Comma-separated models OpenRouter tries if the primary is overloaded. |
| `GEMINI_API_KEY` | one of the two keys | Google AI Studio key. Either key alone is enough. When set, Gemini is the automatic backup when OpenRouter fails or runs out of quota. |
| `LLM_PRIMARY` | no | `openrouter` (default) or `gemini`: which provider answers first. |
| `GEMINI_MODEL` / `GEMINI_FALLBACK_MODELS` | no | Main Gemini model (default `gemini-3.8-flash`) and the ones tried when it is overloaded or out of quota. |
| `GEMINI_REASONING` | no | Gemini thinking effort, `low` by default. |
| `OPENROUTER_REASONING_TOKENS` | no | Cap on reasoning-model "thinking" tokens (default 1500; `0` disables). Without a cap, free reasoning models can spend the whole budget thinking and return nothing. |
| `DATABASE_URL` | prod only | Postgres connection string. Set automatically by the Vercel ↔ Neon integration. |
| `DEMO_PASSWORD` | in production | Shared sign-in password. Locally (`npm run dev`) leave it empty to sign in by picking a teammate; in production sign-in is refused without it. |
| `SESSION_SECRET` | in production | Signs the session cookie (HMAC). Any long random string; production refuses sign-in without it. |

---

## Demo script (about 5 minutes)

Seed teammates: **Priya Nair** (Account Executive), **Dev Patel** (Solutions Architect), **Maya Lin** (Customer Engineering). Contacts: **Marcus Vance** (Northstar Logistics), **Elena Rostova** (Meridian Health), **Jordan Ellis** (Foundry Retail).

1. **Sign in as Priya and open Marcus Vance.** The top card is the call brief: a one-line headline, last contact, the next meeting, what the profile was built from, and anything time-sensitive. Below it, sections grouped by what matters (Priorities, Concerns and risks, How to work with Marcus, What has changed, Role, People around Marcus, Worth asking).
2. **Trace a claim.** Click a source chip under any claim (mail, mic or note icon). The drawer shows the cleaned email, the transcript lines around the quote (with a warning when the speaker label is unverified), or the note, with the matching sentences highlighted.
3. **Show isolation.** Sign out and sign in as **Maya**: her Marcus profile is built only from her own mailbox, meetings and notes, so Priya-only facts (Dan Kowalski, the $50K sign-off) are absent from it. Her Jordan page says "No shared activity yet": no model call, no History.
4. **Replay live CRM activity.** Open **Incoming activity** and **Sync all** (or one by one). Each event reaches only the personal profiles of teammates who can see it, plus the contact's shared team profile:
   - *Email from Jordan* (pre-BFCM freeze): Priya's and Dev's Jordan profiles.
   - *Dev deleted a note* (the rumour that Elena might leave): Dev's Elena profile only. Rules drop what relied on it, without a model call; History never repeats what the note said.
   - *Email from Marcus* (a permanent CISO started) and *Priya edited a note* two minutes later: all three Marcus profiles update; Priya's burst is coalesced into one model call. "Interim InfoSec lead" moves to **What has changed**.
   - *Automatic reply from Elena*: only Maya received it; filtered with no model call.
   - *Maya added a correction* (Epic, not Oracle Health): Maya's Elena profile; corrections outrank older evidence.
   - *Meeting recorded* with Jordan (Priya and Dev attended): the Austin move, the $120K Q1 budget and the no-third-party-JS rule.
   Then open **History** to see each version's trigger, diff and token cost.
5. **Open the Team view tab.** One shared profile built from all three teammates' sources. As Maya, chips with a lock point to emails in Priya's or Dev's mailbox: clicking one shows "Email in Priya Nair's mailbox" and its date, never its text. The team profile can state facts Maya's own profile leaves out (step 3): that is the difference between the two views, and the trade-off explained [below](#private-sources-two-views-of-every-contact-stretch-goal).
6. **Correct the agent.** Hover a claim, click the pencil and type a correction. Your profile usually updates within a minute on the free models; the changed claim is highlighted.
7. **Log activity** pastes any email or a `Speaker: text` transcript. **Reset** (sidebar) restores the seed data.

---

## What the assignment asks for, and where it is

| Requirement | In the UI | API |
|---|---|---|
| Load the seed dataset | Automatic on first request; **Reset** reloads it | `POST /api/reset` |
| Replay `simulatedLiveEvents` | **Incoming activity**: sync one event or **Sync all** | `GET /api/live-events`, `POST /api/live-events` `{eventId}` or `{all:true}` |
| Add an email or meeting transcript | **Log activity** on a contact | `POST /api/contacts/:id/activity-log` `{type:"email"\|"meeting", …}` |
| Add a note or correction | **Notes** tab; pencil on any claim (correction) | `POST /api/contacts/:id/notes` `{kind:"NOTE"\|"FEEDBACK", text, targetClaimId?}` |
| Edit or delete a note | **Notes** tab: edit and delete buttons on your own notes | `PATCH` / `DELETE /api/notes/:id` |
| Overview / summary | "Before your call" card (headline + summary) | `GET /api/contacts/:id` |
| Role, scope, key relationships | **Role and scope**, **People around them** | |
| Goals and priorities | **Priorities** | |
| Concerns, risks, pain points | **Concerns and risks** | |
| Communication preferences, working style | **How to work with them** | |
| Personal details (only when supported) | **Personal**; empty with a neutral message when nothing is there | |
| Open questions or gaps | **Worth asking** | |
| When it was last updated | "Updated …" in the contact header; **History** lists every version | `GET /api/contacts/:id` (profile), `GET /api/contacts/:id/activity` (versions) |
| Traceable citations | Source chip under each claim opens the email, transcript lines or note | `GET /api/sources` |
| Stretch goal: shared profile, private sources | **Team view** tab; locked citations show kind, date and owner only | `GET /api/contacts/:id?view=team`, `GET /api/sources?ref=…&contact=:id` |
| Trigger or watch live updates | Update banner and highlighted changes; **Rebuild** / **Retry** in the ⋯ menu | `POST /api/contacts/:id/actions` `{action:"rebuild"\|"retry"}` |

Every API call acts as the signed-in teammate (session cookie from `POST /api/auth`).

---

## Architecture

```
seed.json / live events / UI
        │
        ▼
 ┌──────────────┐  clean + classify once   ┌──────────────────────────────┐
 │ Ingestion    │ ───────────────────────► │ Postgres                     │
 │ (mutations)  │  emails.clean_text/noise │ emails, email_mailboxes,     │
 └──────┬───────┘                          │ meetings, transcripts, notes │
        │ fan-out: only teammates          │ viewer_changes  (queue)      │
        │ who can see the item             │ viewer_profiles (per pair)   │
        ▼                                  │ viewer_profile_versions (log)│
 ┌──────────────────┐ after() / next poll  └──────────────────────────────┘
 │ viewer_changes   │ ───────────┐
 └──────────────────┘            ▼
          ┌───────────────────────────────────────────┐
          │ Agent worker, one (contact, teammate) pair │  lease lock per pair
          │ 0. visibility gate: getVisibleContext      │  debounce + coalesce
          │ 1. rules (deletes, noise): no model        │
          │ 2. build or patch from visible evidence    │  one model call
          │ 3. provenance check + save new version     │  or keep the old one
          └───────────────────────────────────────────┘
```

- `lib/visibility.ts`: the single visibility gate (mailbox copies, meeting attendance, note authorship) and fan-out.
- `lib/clean.ts`: deterministic email cleaning (cuts Gmail/Outlook quoted history, `CAUTION`/`[EXTERNAL]` banners, common legal footers, mobile signatures) and noise classification (auto-replies, calendar notifications, GitHub/Docs/DocuSign/service-desk/billing/newsletter senders).
- `lib/evidence.ts`: renders the visible evidence as compact, citation-tagged text. Every line carries an id (`email_041`, `transcript_006#7`, `insight_003`) and a role label (*THE CONTACT*, *Northstar colleague*, *our teammate*, *unidentified speaker*).
- `lib/prompts.ts`: grounding, attribution and precedence rules shared by the full-build and patch prompts.
- `lib/agent.ts`: the worker (locking, queue, full build, incremental patch, provenance validation, versioning).
- `lib/llm.ts`: provider adapter (OpenAI-compatible `fetch`) with the OpenRouter → Gemini fallback chain, timeouts, retries, JSON extraction and one repair turn.
- `lib/shared.ts`: the shared team profile's extra prompt rules and the guard that removes copied wording.
- `lib/queries.ts`: what the UI reads: the signed-in teammate's own data, or the team profile with citations they can't open reduced to metadata. `app/api/*`: REST endpoints. `components/*`: the UI.
- `lib/facts.ts`: the optional shared fact cache (see below; off by default).

### Profile shape

A profile has a `summary` (text + sources), dated `events` for the calendar (meetings, deadlines, absences, each with sources), and sections (`role`, `relationships`, `goals`, `concerns`, `communication`, `personal`, `changes`, `openQuestions`), each a list of claims:

```ts
{ id: "c12", text, sources: ["email_041", "transcript_006#7"], basis: "contact" | "colleague" | "teammate" | "correction",
  confidence: "high" | "medium" | "low", asOf: "2026-12-04", person?: "Rachel Cho", updatedIn: 4 }
```

Stable claim ids let patches target exact claims, let corrections attach to a claim, and let the UI show what changed.

---

## Keeping token cost low

| Situation | What happens | Model calls |
|---|---|---|
| First view of a contact | One call over that teammate's cleaned, de-duplicated history. Quoted chains, banners and footers are stripped at ingestion; automated mail is excluded. Measured on the live deployment: 3.0k–14.4k input tokens, 8.3k on average, 1–2 minutes on free models. | 1 per teammate, plus 1 for the team profile |
| No shared activity | Empty state, no prompt at all. | 0 |
| New email / transcript / note | **Patch** call: that teammate's current profile + only the new evidence, plus the existing claims it might make outdated. History is never re-sent. Measured: about 5.8k input tokens on average. | 1 per teammate who can see it, plus 1 for the team profile |
| Several events back to back | Debounced and coalesced per profile: all queued changes go into one patch. | 1 per profile |
| Auto-reply, calendar, notification | Classified at ingestion, recorded as *filtered*. | 0 |
| Note deleted | Rules: drop the citation; drop claims left with no sources. | 0 (a re-check only if a claim partly relied on it) |
| Nothing visible changed | The profile's cache key (hash of its visible sources) is unchanged, so nothing runs. | 0 |

A first build of everything is 11 calls: 8 personal profiles (Maya has no activity with Jordan) and 3 team profiles. The 7 live events cost 9 calls with **Sync all** (6 personal, 3 team), because events that reach the same profile together are coalesced into one patch; synced one at a time they cost 14 (9 personal, 5 team). Counted with the stub model; a re-check after the note deletion can add one. Every call's tokens, model and duration are stored on the version and shown in **History**. A full **Rebuild** is in the ⋯ menu.

---

## Accuracy and grounding

- **Citations are enforced in code, not just asked for.** After every call, each cited id is checked against the evidence that exists for that contact. Unknown ids are dropped, and any claim, open question or calendar entry left without a valid source is discarded.
- **Noisy threads.** Only emails linked to the contact are used; unrelated mailbox traffic (standups, other prospects, alerts, newsletters) never reaches the prompt. Each email is cleaned once at ingestion (quoted Gmail/Outlook history, `[EXTERNAL]`/`CAUTION` banners, common legal footers, mobile signatures cut; known gap: a footer that starts "HIPAA & CONFIDENTIALITY NOTICE" still gets through on 15 of Elena's emails, which costs tokens but not accuracy), and automated mail (auto-replies, calendar notifications, tool alerts) is stored as *filtered* and skipped. In threads where the contact is only CC'd or colleagues talk among themselves, each message is labelled by sender role, so other people's statements are not attributed to the contact.
- **Who said it.** Senders are labelled relative to the contact (the contact / their colleague / our teammate), so "Rachel said they're a GCP shop" is not recorded as Marcus's view. Claims carry a `basis`, shown as *Marcus said*, *Their team said*, *Our team noted* or *Corrected by our team*.
- **Unverified speakers.** Transcript labels such as `Marcus`, `Speaker 2` and `MHS-ConfRoom-3B` are tagged as *label matches the contact; unverified* or *unidentified speaker*. The prompt forbids attributing unidentified lines to the contact, and the source viewer shows the same caveat.
- **Multi-mailbox copies.** One `rfcMessageId` is one email, stored once. Mailbox copies live in `email_mailboxes`, so three copies never count as three confirmations.
- **Contradictions and time.** Team corrections win. Otherwise the newest evidence is current, with notes ahead of older emails and transcripts: a teammate note outranks what came before it, but a later first-hand statement from the contact outranks an older note (the CISO email beats the interim-InfoSec note). What other people said about the contact never outranks the contact's own words. Superseded facts leave the main sections and are kept in **What has changed** (GCP → Azure, June 2026).
- **Speculation.** Rumours (for example "might be leaving") are never stated as fact. At most they appear as an unverified open question, and they disappear when the note is deleted.
- **Deletions and edits.** A deleted note is removed from the database. Claims that cited only that note are dropped by rule, with no model call; claims that also had other sources are re-checked by a patch call. History redacts the deleted note's text, so it is never repeated anywhere. An edited note is treated as new evidence and re-read.
- **No padding.** Empty sections stay empty with a neutral message. One-off events (a conference, an OOO) are not turned into traits.

## Reliability

- **Per-profile lease lock** (`viewer_profiles.lock_token/lock_until`, atomic `UPDATE … WHERE lock_until < now()`): only one worker updates a (contact, teammate) profile at a time, across serverless instances. Crashed workers' leases expire after 4 minutes, and orphaned `processing` changes are re-queued.
- **Queue, not fire-and-forget.** Every mutation writes a `viewer_changes` row for each teammate who can see it first. Work is kicked with `after()`, and any later page load or poll re-kicks it if something is still pending, so a killed function cannot lose an update.
- **Failure never breaks a profile.** Provider 429/5xx/timeouts retry with backoff. Malformed JSON gets one repair turn and lenient schema coercion. If it still fails, the previous version stays live, the changes are marked *failed* with the reason, and the UI offers **Retry**. Failed builds are not retried automatically, which protects free-tier rate limits.
- **Optimistic save.** The new profile is written only while the lock token still matches. Every version is kept in `viewer_profile_versions` with its diff and trigger.

## Private sources: two views of every contact (stretch goal)

The stretch goal asks how a *shared* profile can show citations without leaking restricted raw source text. The app has both:

- **Team view** (the stretch goal as asked). One shared profile per contact, built from every teammate's emails, meetings and notes. Everyone reads the same profile. Citations to a source you can't open show a lock and resolve to **metadata only**: what kind of source it is, when, and whose it is ("Email in Dev Patel's mailbox"), so you can ask that teammate. Never its subject, body, transcript lines or note text.
- **Profile** (the default, "My view"). Each teammate's own profile, built only from what they can see. It goes further than the stretch goal: a shared profile protects the raw text but still states facts from other people's sources, while My view never contains anything its reader can't open.

How the Team view keeps raw text out (`lib/shared.ts`, `restrictedSource` in `lib/evidence.ts`):

1. **Facts, not wording.** The team prompt tells the model to state facts in its own words and never quote a source. Code enforces it before anything is stored: any sentence in the profile, its History diff or its update summary that repeats 10 or more consecutive words of any source of the contact is removed (`stripVerbatim`).
2. **Restricted citations are metadata only.** `/api/sources` returns the full source only if the reader can open it (`canOpenSource`). For a team-profile citation they can't open it returns kind, date and owner; without the team context it returns 404.
3. **Queue labels without subjects.** The team profile's update queue records only what kind of thing arrived ("New email", "A teammate edited a note"), never a sender or subject, so History can't leak them either.
4. **Same pipeline.** The team profile is the pseudo-viewer `team` (not a user id, so no session can be it) in the same tables, locks, queue and validation as every personal profile. Every incoming item also queues an update for it, notes and corrections included. A correction made with the pencil names a claim of its author's own profile; claims are numbered per profile, so the team update gets the correction without that number and changes only what it clearly contradicts.

![Team view: Dev opens a claim citing one of his own emails and one locked email from Priya and Maya's mailboxes](docs/images/team-view.jpg)

Trade-off, stated plainly: the Team view protects raw text, not facts. If only Priya received "the budget needs a $50K sign-off", Maya's Team view can say so (citing a locked email in Priya's mailbox). When facts themselves must stay private, use My view.

### My view: one profile per teammate

Every teammate gets their own profile of each contact, generated only from what they can see: nine profiles in the demo (3 teammates x 3 contacts). Citations are always openable, because they can only point to a source the reader has access to. This is the default because a shared profile, even with claims masked, still shares facts: a model that read every mailbox blends private details into ordinary sentences.

- **Visibility rules** live in one module, `lib/visibility.ts`:
  - Email: the teammate has a mailbox copy of that message (`email_mailboxes`) and it is linked to the contact. Checked per message, never per thread.
  - Meeting and transcript: the teammate is an internal attendee.
  - Note: `canViewInsight(viewer, insight)`, author-only today. Edits and deletes use the same rule.
- **One gate.** `getVisibleContext(viewerId, contactId)` returns the only emails, transcripts and notes the model may see. `buildEvidence` and `validRefs` call it, so the full build, incremental updates, rebuilds, citation checks and the source viewer all filter *before* a prompt exists.
- **Storage per pair.** `viewer_profiles`, `viewer_profile_versions` and `viewer_changes` are keyed by (contact, viewer). An incremental update patches that teammate's own previous profile with their own new evidence.
- **Provenance.** After generation every claim, event and summary citation is re-validated against the teammate's visible set; anything without a visible source is dropped before it is stored.
- **Per-viewer surfaces.** Summary, update banner, History, calendar and the Incoming list are all read from the teammate's own data. In this view there is no masking and no "private" placeholder: a profile never contains anything its reader can't see.
- **Fan-out.** A new email queues work only for teammates who have it in their mailbox, a transcript only for attendees, a note only per `canViewInsight`. Other personal profiles are not touched; the contact's team profile is updated too. Deleting a note purges it and re-checks only the profiles that used it.
- **Empty state.** With no shared activity (Maya and Jordan) the profile is "No shared activity yet", with no model call and no History.
- **Cache.** Each profile stores a hash of its visible source ids and versions; it is regenerated only when that hash changes.

**Tests** (`scripts/qa-isolation.mjs`). Start `npm run dev` in one terminal, then run these in another; each resets the local database first:

- `npm test` (same as `node scripts/qa-isolation.mjs --stub`): the isolation suite with a stub model, described below. No API key or quota needed.
- `npm run test:real` (`node scripts/qa-isolation.mjs`): resets, builds every profile with the real model, applies the seven live events and fails loudly on any violation: provenance, visible email counts, must-not and must-have strings, live-event fan-out, stale or duplicate claims.
- The stub model runs the same isolation checks with a model that echoes everything it is given and deliberately cites other teammates' sources, so a leak or a missing provenance check cannot hide. No model quota needed.
- `npm run test:order` (`--g1 --stub`): rebuilds Elena in both orders and concurrently, checking nobody's output cites a source they can't see.
- The Team view is checked in `npm test` too, for every teammate and contact, before and after the live events: every citation the reader can't open is marked restricted, opening it returns metadata only (and 404 without the team context), and no text in the team profile repeats 10+ words of any source. The stub model echoes source text on purpose, so the wording guard is exercised. It also checks that a correction reaches the team profile without its author's claim number. `node scripts/qa-isolation.mjs --team` runs the same checks on the current data (for example after a real-model build).

### Shared fact cache (experimental, off by default)

`PROFILE_PIPELINE=facts` switches to a prototype that extracts each source once and shares the facts between everyone who can see that source, without weakening isolation. Optional reading: [docs/fact-cache.md](docs/fact-cache.md).

**Source highlighting.** When a source opens, the sentences that best match the statement (shared key words and numbers) are highlighted and scrolled into view. It is deterministic and needs no model call.

**Ordering.** Each claim carries `urgency` (`high` for a deadline within ~30 days, an ultimatum or an active blocker). Sections list urgent claims first, then newest first.

---

## Security and privacy

- **Sign-in.** Locally (`npm run dev`) you sign in by picking a teammate. In production both `DEMO_PASSWORD` and `SESSION_SECRET` must be set: if either is missing, sign-in is refused and existing session cookies are rejected, so a misconfigured deploy never lets anyone in. Sessions are HMAC-signed, HTTP-only cookies; the `/api/debug/*` routes return 404 in production.
- **Secrets.** `.env` and every `.env*` file except `.env.example` (placeholders only) are git-ignored, and no key has ever been committed.
- **People's data.** The app builds profiles of real people from their emails. In production I would add a retention limit on raw emails and transcripts, a way to exclude or erase a contact on request (deleting their sources already removes them from every profile), and a deterministic filter for sensitive categories (health, family) on top of the prompt rule that already excludes them.

---

## Trade-offs and what I'd change at scale

- **Patch vs. periodic rebuild.** Patches are cheap but can drift over hundreds of updates. I'd add a scheduled low-priority rebuild (for example weekly, or after N patches) and compare it against the patched version as an automatic quality check.
- **Full-history first build.** Fine at up to ~15k tokens. For contacts with years of history the first build should not be one prompt: the experimental shared fact cache above (per-source extraction, audience digests) is the start of that design.
- **Worker model.** `after()` + polling is enough for a demo on Vercel. In production I'd use a durable queue (Vercel Queues, SQS or Postgres `SKIP LOCKED`) with per-contact concurrency 1 and dead-lettering.
- **Noise classifier.** It is rule-based on purpose (free, predictable). A tiny model could catch edge cases (for example vendor marketing from a human sender).
- **Free models.** Free providers are often overloaded (shared upstream rate limits), and free accounts are limited to about 50 requests a day. The app tolerates this with fallback models, retries, and "keep the last good profile". With the free models used here, full builds took 3.0k–14.4k input tokens (1–2 minutes) and incremental updates about 5.8k. Pin a paid model in `OPENROUTER_MODEL` for consistent latency.
- **Code-enforced guardrails over prompt-only rules.** Real-model testing showed models sometimes ignore instructions, so the important rules are also enforced after the call: citation validation, downgrading "said by the contact" claims backed only by unverified speakers to *Unconfirmed*, and stripping ids or metadata copied into claim text. Sensitive personal data (health and similar) is excluded by the prompt. A deterministic filter would be the next step.
- **Evaluation.** `scripts/qa-isolation.mjs` asserts on isolation and on each seed quirk (GCP → Azure, the ended interim role, rumour deletion, OOO noise, Epic vs Oracle). Next step: score claim quality against hand-written expected profiles.

---

Shared for review as part of a take-home assignment; no license is granted.
