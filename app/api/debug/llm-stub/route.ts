import { fail, json } from "@/lib/api";
import { llmStubCaptures, setLlmStub } from "@/lib/llm";

export const dynamic = "force-dynamic";

/** Development aid for scripts/qa-isolation.mjs --stub: turn the model stub on or off, read its captures. */
export async function GET() {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  return json({ on: llmStubCaptures() !== null, captures: llmStubCaptures() ?? [] });
}

export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  try {
    const { on } = (await req.json()) as { on?: boolean };
    setLlmStub(Boolean(on));
    return json({ on: Boolean(on) });
  } catch (err) {
    return fail(err);
  }
}
