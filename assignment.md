# Take-Home Assignment: Contact Profile Agent

## Background

In a sales CRM, context about a client contact ends up scattered across email threads, meeting transcripts, and quick notes written by different teammates. Before joining a call, a salesperson should not have to dig through dozens of email chains and long transcripts to remember what a contact cares about, how they prefer to work, or what worried them last quarter.

Your task is to build a working prototype of a **Contact Profile Agent** that turns raw interaction data for a person into a structured, grounded, and easy-to-read profile.

---

## What You Need to Build

Build a small, runnable application (API plus a simple web UI) that demonstrates the full flow end to end using the attached seed dataset (`contact-profile-seed-data.json`):

1. **Data ingestion and live updates:**
   Load the attached seed dataset (`contact-profile-seed-data.json`), which contains 3 target contacts alongside realistic, messy CRM activity: emails, multi-speaker meeting transcripts, and teammate notes.
   Also build a way to simulate live CRM activity over time (for example, replaying the `simulatedLiveEvents` included in the JSON or triggering actions from the UI/API):
   - Add new emails or meeting transcripts
   - Add a new teammate note or correction
   - Edit or delete an existing note

2. **Profile generation agent:**
   Build an agent pipeline that turns a contact's raw data into a structured profile useful for a salesperson preparing for a call. At a minimum, cover:
   - Short overview / summary of the person
   - Role, scope, and key relationships
   - Goals and priorities
   - Concerns, risks, or pain points
   - Communication preferences and working style
   - Notable personal or relationship details (only when supported by the data; leave empty or note gaps when nothing is there)
   - Open questions or gaps

3. **Profile viewer:**
   Display each contact's generated profile cleanly so a user can read it, see when it was last updated, inspect where specific claims came from (traceable citations), and trigger or watch live updates.

---

## Provided Seed Dataset & Data Format

The attached file `contact-profile-seed-data.json` mirrors how a real CRM stores interaction data. You should use it as your initial dataset (and you are welcome to add extra test cases on top).

### Top-level structure

- `users`: Internal CRM teammates (`id`, `name`, `email`, `role`).
- `contacts`: The 3 target contacts to profile (`id`, `name`, `email`, `company`, `title`, `phone`).
- `emails`: 141 messages across 43 threads (`id`, `threadId`, `rfcMessageId`, `mailboxUserId`, `fromEmail`, `fromName`, `toEmails`, `ccEmails`, `subject`, `sentAt`, `snippet`, `bodyText`, `isInbound`, `attachments`).
- `emailMailboxes`: Maps each stored email to every internal teammate's mailbox that received a copy (`emailId`, `userId`, `gmailId`).
- `contactEmailLinks`: Links stored emails to target contacts (`contactId`, `emailId`).
- `meetings` & `meetingTranscripts`: 6 meetings with 82 timestamped transcript utterances (`ordinal`, `participantId`, `speakerName`, `speakerUserId`, `text`, `startTime`, `endTime`).
- `contactInsights`: 9 teammate notes and corrections (`id`, `contactId`, `userId`, `authorName`, `kind`: `"NOTE"` or `"FEEDBACK"`, `text`, `createdAt`).
- `simulatedLiveEvents`: 7 staged follow-up events (`EMAIL_ADDED`, `TRANSCRIPT_ADDED`, `INSIGHT_ADDED`, `INSIGHT_UPDATED`, `INSIGHT_DELETED`) for demonstrating how your pipeline handles incoming changes, corrections, deletions, noise, and back-to-back updates.

### Real-world quirks in the dataset

Just like production CRM data, this dataset is intentionally messy:

- **Not every email belongs to a target contact.** The `emails` table includes unrelated background mailbox messages (internal standups, other prospects, SaaS alerts, newsletters) as well as multi-person threads where the contact is only CC'd or colleagues talk back and forth.
- **Noisy email bodies.** Many messages include multi-level Gmail and Outlook quoted reply chains, `[EXTERNAL]` security banners, corporate confidentiality footers, mobile signatures, calendar invites, out-of-office replies, and automated tool notifications.
- **Multi-mailbox copies.** The same message often lands in two or three teammates' inboxes (`emailMailboxes` links one `rfcMessageId` to multiple `userId`s). It represents one message, not multiple independent confirmations.
- **Unverified transcript speakers.** Utterances carry only a display label (`speakerName`), such as `"Marcus"`, `"Speaker 2"`, or `"MHS-ConfRoom-3B"`, rather than a guaranteed email address. Being on the meeting invite does not prove who spoke a given line.
- **Evolving facts, contradictions, and rumors.** Priorities, tools, and roles change across months. Teammate notes can become stale, contain speculation that later emails contradict, or be corrected (`kind: "FEEDBACK"`) or deleted altogether.
- **Uneven data volume.** One contact has deep multi-month history, another has medium compliance-heavy history, and the third is newer and sparser.

---

## Real-World Constraints to Design For

Assume this prototype will eventually run in production for hundreds of contacts over many months. Design your architecture with these constraints in mind:

1. **Live, continuously growing data:**
   Data does not arrive all at once. New emails, transcripts, and notes come in continuously, and teammates occasionally edit or delete earlier notes. Your system should keep each contact's profile accurate as things change.
2. **Strict token and API cost limits:**
   Assume every LLM call is billed per token. Active contacts accumulate hundreds of long emails and meeting transcripts over time, so your design should keep token usage, cost, and latency low when new data arrives without sacrificing profile accuracy.
3. **Accuracy, grounding, and contradictions:**
   - Do not invent facts to fill empty sections, and do not turn casual one-off mentions (such as a single trip) into permanent traits.
   - Distinguish between what the contact actually said, what a colleague noted or speculated about them, and what another attendee said in the same thread or meeting.
   - Preferences, roles, and technical choices change over time. Handle conflicting, outdated, or deleted evidence cleanly.
   - Let a reader trace claims back to the specific email, transcript excerpt, or note that supports them.
4. **Reliability under failure or concurrent updates:**
   If an agent call fails, times out, or returns malformed output, or if several new interactions arrive back to back for the same contact, the system should fail gracefully and avoid leaving a contact with a broken or missing profile.
5. **Optional stretch goal (shared profile, private sources):**
   In a real sales team, multiple teammates contribute emails and notes to one shared contact profile, but Teammate A is not allowed to read Teammate B's private emails or notes. Notice that `emailMailboxes` and `contactInsights.userId` record which teammate owns each raw source. If you have time, think through (or implement) how a shared profile can show citations without leaking restricted raw source text to a viewer who does not have access to that mailbox or note.

---

## Setting Up the Local Agent (Free Options)

You do not need paid API credits or internal company infrastructure to build this. Keep the LLM behind a clean adapter or local service endpoint so the backing model can be swapped later without rewriting the rest of the app.

Pick whichever free setup works best on your machine:

### Option A: Fully local with Ollama (free, runs offline)
1. Install Ollama from https://ollama.com
2. Pull a model with solid JSON/instruction following (for example, `qwen2.5:7b` or `llama3.1:8b`, or `qwen2.5:3b` / `gemma3:4b` if RAM is limited):
   ```bash
   ollama pull qwen2.5:7b
   ```
3. Ollama exposes an OpenAI-compatible HTTP API locally at `http://localhost:11434/v1/chat/completions`, which works with plain `fetch`, the OpenAI SDK, Vercel AI SDK, LangGraph, or PydanticAI.

### Option B: Free cloud API tier (fastest if your laptop has limited RAM)

- **Google AI Studio (Gemini API free tier):** Create a free key at https://aistudio.google.com and use `gemini-2.5-flash` or `gemini-2.5-flash-lite` (supports structured JSON output out of the box).
- **Groq (free tier):** Create a free key at https://console.groq.com for fast inference on Llama/Qwen models via an OpenAI-compatible endpoint (`https://api.groq.com/openai/v1`).
- **OpenRouter (free `:free` models):** Create a free key at https://openrouter.ai (no credit card required) and call the OpenAI-compatible endpoint (`https://openrouter.ai/api/v1`) with any `:free` model. All of the options below support structured outputs and tool calling:
  - `openrouter/free`: OpenRouter's free auto-router, which picks an available free model matching your request's capabilities (handy since individual `:free` models rotate).
  - `google/gemma-4-31b-it:free` or `google/gemma-4-26b-a4b-it:free`
  - `z-ai/glm-5.3:free`
  - `nvidia/nemotron-3.5-super-vl:free`
  - Browse the current live list at https://openrouter.ai/models?max_price=0. Free models are rate-limited (around 20 requests/min and 50 requests/day on accounts without purchased credits), so keeping LLM calls efficient also helps during testing.

You are also free to use your own LLM subscription or another framework/provider if you prefer. Document clearly how to configure it via `.env`.

---

## What to Submit

1. **Git repository** (or zip) with working code, the seed loader, and UI/API controls to replay live events and add, edit, or delete notes.
2. **A short `README.md`** covering:
   - Setup and run instructions (including `.env` configuration for your chosen LLM provider)
   - System architecture (how raw sources flow into a stored profile)
   - How you keep LLM token usage and cost low as new data arrives
   - How you handle noisy threads, unverified speakers, contradictions, deletions, citations, and agent failures
   - Key trade-offs you made and what you would change at larger scale
3. **A brief walkthrough** (short screen recording or ready to demo live in the interview).

We care more about sound engineering trade-offs, grounded outputs, and a clean working demo than visual polish.
