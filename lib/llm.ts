/**
 * Minimal OpenAI-compatible chat adapter (OpenRouter by default). Swapping
 * providers only needs a different base URL / key / model in .env.
 */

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

export function llmConfigured() {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

export function modelName() {
  return process.env.OPENROUTER_MODEL || "openrouter/free";
}

function reasoningBudget() {
  const v = Number(process.env.OPENROUTER_REASONING_TOKENS ?? 1500);
  return Number.isFinite(v) && v >= 0 ? v : 1500;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callOnce(
  messages: { role: "system" | "user" | "assistant"; content: string }[],
  opts: { maxTokens: number; timeoutMs: number },
): Promise<LlmResult> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new LlmError("OPENROUTER_API_KEY is not set.", false);
  const base = (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "");
  const fallbacks = (process.env.OPENROUTER_FALLBACK_MODELS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "X-Title": "Contact Profile Agent",
      },
      body: JSON.stringify({
        model: modelName(),
        ...(fallbacks.length ? { models: [modelName(), ...fallbacks] } : {}),
        messages,
        temperature: 0.1,
        // Reasoning models otherwise spend the whole budget thinking and return
        // no answer: cap the thinking and reserve the rest for the JSON.
        max_tokens: opts.maxTokens + reasoningBudget(),
        response_format: { type: "json_object" },
        reasoning: reasoningBudget() > 0 ? { max_tokens: reasoningBudget(), exclude: true } : { enabled: false },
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
      msg = JSON.parse(raw)?.error?.message || msg;
    } catch {}
    const retryable = res.status === 429 || res.status >= 500 || res.status === 408;
    throw new LlmError(`Model provider returned ${res.status}: ${msg}`, retryable);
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
      `[llm] empty content from ${data.model}: finish=${ch?.finish_reason}/${ch?.native_finish_reason} ` +
        `completion=${data.usage?.completion_tokens} reasoning=${data.usage?.completion_tokens_details?.reasoning_tokens} ` +
        `reasoningChars=${ch?.message?.reasoning?.length ?? 0}`,
    );
  }
  if (!content)
    throw new LlmError(
      `The model (${data.model ?? modelName()}) returned an empty response. Free models are often overloaded; try again shortly.`,
      true,
    );
  return {
    content,
    model: data.model || modelName(),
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
  opts: { maxTokens?: number; timeoutMs?: number } = {},
): Promise<{ value: T; model: string; tokensIn: number; tokensOut: number }> {
  const callOpts = { maxTokens: opts.maxTokens ?? 6000, timeoutMs: opts.timeoutMs ?? 150_000 };
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  let tokensIn = 0;
  let tokensOut = 0;
  let lastError: Error | null = null;
  let repaired = false;

  for (let attempt = 0; attempt < 4; attempt++) {
    let result: LlmResult;
    try {
      result = await callOnce(messages, callOpts);
    } catch (err) {
      lastError = err as Error;
      if (err instanceof LlmError && err.retryable && attempt < 2) {
        await sleep(1500 * (attempt + 1) ** 2);
        continue;
      }
      throw err;
    }
    tokensIn += result.tokensIn;
    tokensOut += result.tokensOut;
    try {
      const value = parse(extractJson(result.content));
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
