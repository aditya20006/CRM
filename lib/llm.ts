/**
 * Minimal OpenAI-compatible chat adapter: OpenRouter first, Gemini (Google AI
 * Studio) as the automatic backup. LLM_PRIMARY=gemini swaps the order.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/* ---------- Test stub (development only) ----------
 * When on, completeJson records every prompt with the profile it was built for and
 * returns a canned answer instead of calling a model. Kept on globalThis so every
 * route bundle in the dev server shares one switch and one capture list. */
/** What a model call is for. Extraction reads one source; digest one audience; assemble and patch one viewer. */
export type LlmPurpose = "extract" | "digest" | "assemble" | "patch";

/** Who a model call is for: a profile (viewer + contact), one source, or one audience. */
export interface LlmCallContext {
  contactId: string;
  viewerId: string | null;
  purpose?: LlmPurpose;
  /** extract: the one source in the prompt. */
  sourceId?: string;
  /** digest: the audience key; assemble/patch: the digests the prompt was built from. */
  audience?: string;
  digests?: string[];
}
export interface LlmCapture extends Omit<LlmCallContext, "purpose"> {
  kind: "full" | "patch";
  purpose: LlmPurpose;
  system: string;
  user: string;
}
const g = globalThis as unknown as {
  __llmCtx?: AsyncLocalStorage<LlmCallContext>;
  __llmStub?: { captures: LlmCapture[] };
};
export const llmContext = (g.__llmCtx ??= new AsyncLocalStorage());
export function setLlmStub(on: boolean) {
  if (process.env.NODE_ENV === "production") return;
  g.__llmStub = on ? { captures: [] } : undefined;
}
export const llmStubCaptures = () => g.__llmStub?.captures ?? null;

/** Calls and tokens per purpose since the last reset (cost reporting; kept per process). */
type Usage = Record<string, { calls: number; tokensIn: number; tokensOut: number }>;
const usageStore = globalThis as unknown as { __llmUsage?: Usage };
export function llmUsage(reset = false): Usage {
  const out = usageStore.__llmUsage ?? {};
  if (reset) usageStore.__llmUsage = {};
  return out;
}
function recordUsage(purpose: string, tokensIn: number, tokensOut: number) {
  const u = (usageStore.__llmUsage ??= {});
  const p = (u[purpose] ??= { calls: 0, tokensIn: 0, tokensOut: 0 });
  p.calls++;
  p.tokensIn += tokensIn;
  p.tokensOut += tokensOut;
}

/** Fact lines as facts.ts renders them: "[ref][ref] text". */
function stubFactLines(text: string) {
  const out: { refs: string[]; text: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^((?:\[[^\]\s]+\])+)\s+(.+)$/.exec(line.trim());
    if (m) out.push({ refs: [...m[1].matchAll(/\[([^\]]+)\]/g)].map((x) => x[1]), text: m[2].slice(0, 240) });
  }
  return out;
}

function stubAnswer(user: string, purpose: LlmPurpose) {
  const ref = user.match(/\[((?:email|insight)_[\w-]+|transcript_[\w-]+#\d+)\]/)?.[1];
  // Ids from other sources, so the tests show the server drops them.
  const foreign = ["email_110", "insight_003", "transcript_001#4"];
  if (purpose === "extract") {
    // Echo: one fact per line of the source (up to 6), plus one citing another source.
    const lines = user.split("\n").map((l) => l.trim()).filter((l) => l.length > 25 && !/^(##|EXTRACT|SOURCE|Invitees|Speaker labels)/.test(l));
    const own = user.match(/\[([^\]]+)\]/g)?.map((x) => x.slice(1, -1)) ?? [];
    const facts = lines.slice(0, 6).map((l) => {
      const lineRef = /^\[([^\]]+)\]/.exec(l)?.[1];
      return { text: l.replace(/^\[[^\]]+\]\s*/, "").slice(0, 200), sources: [lineRef ?? own[0]].filter(Boolean), basis: "teammate", confidence: "medium" };
    });
    return { facts: [...facts, { text: "Stub fact citing another source.", sources: foreign.filter((f) => !own.includes(f)) }], events: [] };
  }
  const facts = stubFactLines(user);
  if (purpose === "digest")
    return { statements: [...facts.slice(0, 40).map((f) => ({ text: f.text, sources: f.refs })), { text: "Stub digest line citing another audience's source.", sources: foreign }] };
  if (purpose === "patch") {
    const fresh = stubFactLines(user.split("NEW OR CHANGED EVIDENCE")[1] ?? "");
    return { changeSummary: "Stub update.", summary: null, ops: fresh.slice(0, 10).map((f) => ({ op: "add", section: "goals", claim: { text: f.text, sources: f.refs } })) };
  }
  // Misbehaves on purpose: also cites ids from outside the prompt (other teammates' sources,
  // another contact's) so the test shows the server drops them before saving.
  return {
    summary: { text: "Stub summary used by the isolation test.", sources: ref ? [ref, ...foreign] : foreign },
    sections: {
      role: [
        ...(ref ? [{ text: "Stub claim with a valid source.", sources: [ref] }] : []),
        { text: "Stub claim citing only sources outside the prompt.", sources: foreign },
        ...(ref ? [{ text: "Stub claim mixing a valid and foreign sources.", sources: [ref, ...foreign] }] : []),
      ],
      // Echo of the facts it was given, so leak checks see exactly what reached this viewer.
      goals: facts.slice(0, 60).map((f) => ({ text: f.text, sources: f.refs })),
    },
    events: [{ title: "Stub event citing a foreign source", start: "2026-07-20", kind: "meeting", sources: ["email_110"] }],
  };
}

export interface LlmResult {
  content: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
  }
}

/**
 * Providers in order of preference. Gemini (Google AI Studio) first when its key
 * is set, OpenRouter as the backup. Both speak the OpenAI chat format.
 */
interface Provider {
  /** Unique per entry, e.g. "gemini:gemini-3.6-flash". */
  id: string;
  kind: "gemini" | "openrouter";
  base: string;
  key: string;
  model: string;
  extra: Record<string, unknown>;
}

function providers(purpose: LlmPurpose = "assemble"): Provider[] {
  const list: Provider[] = [];
  // Extraction reads one source at a time: a cheaper model and a small reasoning budget.
  const extract = purpose === "extract";
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    // Google's newest models are often overloaded (503), so several are tried in turn.
    const models = [
      ...(extract && process.env.GEMINI_EXTRACT_MODEL ? [process.env.GEMINI_EXTRACT_MODEL] : []),
      process.env.GEMINI_MODEL || "gemini-3.8-flash",
      ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.6-flash,gemini-3.5-flash,gemini-flash-latest").split(","),
    ]
      .map((m) => m.trim())
      .filter((m, i, a) => m && a.indexOf(m) === i);
    for (const model of models) {
      list.push({
        id: `gemini:${model}`,
        kind: "gemini",
        base: "https://generativelanguage.googleapis.com/v1beta/openai",
        key: geminiKey,
        model,
        // Thinking on "low": enough to weigh context, fast enough for live updates.
        extra: { reasoning_effort: (extract && process.env.GEMINI_EXTRACT_REASONING) || process.env.GEMINI_REASONING || "low" },
      });
    }
  }
  if (process.env.OPENROUTER_API_KEY) {
    const model = (extract && process.env.OPENROUTER_EXTRACT_MODEL) || process.env.OPENROUTER_MODEL || "openrouter/free";
    const fallbacks = (process.env.OPENROUTER_FALLBACK_MODELS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    // Some models (GLM-5.3) refuse requests with reasoning off, so extraction keeps a small budget.
    const budget = extract ? Number(process.env.OPENROUTER_EXTRACT_REASONING_TOKENS ?? 300) || 300 : reasoningBudget();
    list.push({
      id: "openrouter",
      kind: "openrouter",
      base: (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, ""),
      key: process.env.OPENROUTER_API_KEY,
      model,
      extra: {
        ...(fallbacks.length ? { models: [model, ...fallbacks] } : {}),
        // Reasoning models otherwise spend the whole budget thinking and return no answer.
        reasoning: budget > 0 ? { max_tokens: budget, exclude: true } : { enabled: false },
        __reasoningBudget: budget,
      },
    });
  }
  // OpenRouter answers first and Gemini is the backup, unless LLM_PRIMARY=gemini.
  const first = (process.env.LLM_PRIMARY || "openrouter").toLowerCase().startsWith("gem") ? "gemini" : "openrouter";
  return [...list.filter((p) => p.kind === first), ...list.filter((p) => p.kind !== first)];
}

export function llmConfigured() {
  return providers().length > 0;
}

export function modelName() {
  return providers("assemble")[0]?.model ?? "not configured";
}

function reasoningBudget() {
  const v = Number(process.env.OPENROUTER_REASONING_TOKENS ?? 1500);
  return Number.isFinite(v) && v >= 0 ? v : 1500;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Providers that hit a daily or per-minute quota are skipped for a while. */
const coolingUntil = new Map<string, number>();
const isQuota = (msg: string) => /\b429\b|quota|rate limit|resource_exhausted|per-day|per day/i.test(msg);

async function callOnce(
  provider: Provider,
  messages: { role: "system" | "user" | "assistant"; content: string }[],
  opts: { maxTokens: number; timeoutMs: number },
): Promise<LlmResult> {
  const { __reasoningBudget, ...extra } = provider.extra as { __reasoningBudget?: number };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${provider.base}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${provider.key}`,
        "Content-Type": "application/json",
        ...(provider.kind === "openrouter" ? { "X-Title": "Contact Profile Agent" } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: 0.1,
        max_tokens: opts.maxTokens + (__reasoningBudget ?? 0),
        response_format: { type: "json_object" },
        ...extra,
      }),
    });
  } catch (err) {
    const aborted = (err as Error).name === "AbortError";
    throw new LlmError(aborted ? "The model timed out." : `Network error: ${(err as Error).message}`, true);
  } finally {
    clearTimeout(timer);
  }

  const raw = await res.text();
  if (!res.ok) {
    let msg = raw.slice(0, 300);
    try {
      const parsed = JSON.parse(raw);
      msg = (Array.isArray(parsed) ? parsed[0] : parsed)?.error?.message || msg;
    } catch {}
    const retryable = res.status === 429 || res.status >= 500 || res.status === 408;
    throw new LlmError(`${provider.kind === "gemini" ? `Gemini (${provider.model})` : "OpenRouter"} returned ${res.status}: ${msg}`, retryable);
  }
  let data: {
    model?: string;
    error?: { message?: string };
    choices?: { message?: { content?: string; reasoning?: string }; finish_reason?: string; native_finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
  };
  try {
    data = JSON.parse(raw);
  } catch {
    throw new LlmError("Model provider returned a non-JSON response.", true);
  }
  if (data.error) throw new LlmError(`Model error: ${data.error.message ?? "unknown"}`, true);
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    const ch = data.choices?.[0];
    console.error(
      `[llm] empty content from ${data.model ?? provider.model}: finish=${ch?.finish_reason}/${ch?.native_finish_reason} ` +
        `completion=${data.usage?.completion_tokens} reasoning=${data.usage?.completion_tokens_details?.reasoning_tokens}`,
    );
    throw new LlmError(`The model (${data.model ?? provider.model}) returned an empty response. Try again shortly.`, true);
  }
  return {
    content,
    model: data.model || provider.model,
    tokensIn: data.usage?.prompt_tokens ?? 0,
    tokensOut: data.usage?.completion_tokens ?? 0,
  };
}
/** Extracts the first JSON object from a model reply (tolerates fences / prose). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No JSON object found in the model reply.");
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * Calls the model and validates the JSON with `parse`. Retries transient
 * provider errors with backoff, and gives the model one repair attempt when
 * the output is malformed. Throws if nothing valid comes back, so callers can
 * keep the previous profile intact.
 */
export async function completeJson<T>(
  system: string,
  user: string,
  parse: (value: unknown) => T,
  opts: { maxTokens?: number; timeoutMs?: number; purpose?: LlmPurpose } = {},
): Promise<{ value: T; model: string; tokensIn: number; tokensOut: number }> {
  const stub = g.__llmStub;
  const ctx = llmContext.getStore();
  const purpose: LlmPurpose = opts.purpose ?? ctx?.purpose ?? (/^CURRENT PROFILE/.test(user) ? "patch" : "assemble");
  if (stub) {
    stub.captures.push({
      contactId: ctx?.contactId ?? "",
      viewerId: ctx?.viewerId ?? null,
      sourceId: ctx?.sourceId,
      audience: ctx?.audience,
      digests: ctx?.digests,
      kind: purpose === "patch" ? "patch" : "full",
      purpose,
      system,
      user,
    });
    return { value: parse(stubAnswer(user, purpose)), model: "stub", tokensIn: 0, tokensOut: 0 };
  }
  const callOpts = { maxTokens: opts.maxTokens ?? 6000, timeoutMs: opts.timeoutMs ?? 150_000 };
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  let tokensIn = 0;
  let tokensOut = 0;
  let lastError: Error | null = null;
  let repaired = false;

  const all = providers(purpose);
  if (!all.length) throw new LlmError("No model is configured. Add GEMINI_API_KEY or OPENROUTER_API_KEY.", false);
  // Skip providers that recently ran out of quota, unless every one has.
  const ready = all.filter((p) => (coolingUntil.get(p.id) ?? 0) < Date.now());
  const queue = ready.length ? ready : all;
  let pi = 0;
  let tries = 0;
  let waited = false;
  const failures: string[] = [];

  for (let attempt = 0; attempt < (queue.length + 4) * 2; attempt++) {
    const provider = queue[pi];
    let result: LlmResult;
    try {
      result = await callOnce(provider, messages, callOpts);
    } catch (err) {
      lastError = err as Error;
      const msg = (err as Error).message;
      const retryable = err instanceof LlmError && err.retryable;
      if (isQuota(msg)) coolingUntil.set(provider.id, Date.now() + (/per.?day|daily/i.test(msg) ? 60 : 2) * 60_000);
      const busy = /\b503\b|overloaded|high demand|unavailable|timed out/i.test(msg);
      if (busy) coolingUntil.set(provider.id, Date.now() + 2 * 60_000);
      // Out of quota, overloaded or failing repeatedly: move on to the next provider.
      if (pi + 1 < queue.length && (isQuota(msg) || busy || !retryable || tries >= 1)) {
        failures.push(msg.slice(0, 140));
        console.warn(`[llm] ${provider.id} failed (${msg.slice(0, 120)}); switching to ${queue[pi + 1].id}`);
        pi++;
        tries = 0;
        continue;
      }
      if (retryable && tries < 2) {
        tries++;
        await sleep(1500 * tries ** 2);
        continue;
      }
      // Every model is rate-limited (often a per-minute token cap when several profiles build at
      // once): wait once and go through the chain again before giving up.
      if (!waited && (isQuota(msg) || failures.some(isQuota))) {
        waited = true;
        console.warn("[llm] every model is rate-limited; waiting 40s and trying again");
        await sleep(40_000);
        for (const p of queue) coolingUntil.delete(p.id);
        failures.length = 0;
        pi = 0;
        tries = 0;
        continue;
      }
      if (failures.length) throw new LlmError(`No model could answer. ${[...failures, msg.slice(0, 140)].join(" · ")}`, retryable);
      throw err;
    }
    tokensIn += result.tokensIn;
    tokensOut += result.tokensOut;
    try {
      const value = parse(extractJson(result.content));
      recordUsage(purpose, tokensIn, tokensOut);
      return { value, model: result.model, tokensIn, tokensOut };
    } catch (err) {
      lastError = err as Error;
      if (repaired) break;
      repaired = true;
      messages.push(
        { role: "assistant", content: result.content.slice(0, 12000) },
        {
          role: "user",
          content: `That reply was not valid for the required JSON schema (${String((err as Error).message).slice(0, 400)}). Reply again with ONLY the corrected JSON object.`,
        },
      );
    }
  }
  throw new LlmError(`The model returned malformed output. ${lastError?.message ?? ""}`.trim(), true);
}
