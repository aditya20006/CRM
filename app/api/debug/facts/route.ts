import { fail, json } from "@/lib/api";
import { q } from "@/lib/db";
import { digestReadsForTests, setDigestMinForTests } from "@/lib/facts";
import { llmUsage } from "@/lib/llm";
import { PIPELINE } from "@/lib/agent";

export const dynamic = "force-dynamic";

/** Development aid for scripts/qa-isolation.mjs: inspect the fact cache and digest reads. */
export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  const contact = new URL(req.url).searchParams.get("contact");
  const where = contact ? `WHERE contact_id = $1` : "";
  const args = contact ? [contact] : [];
  return json({
    extractions: await q(`SELECT contact_id, source_id, source_version, facts, model, tokens_in, tokens_out FROM source_extractions ${where} ORDER BY contact_id, source_id`, args),
    digests: await q(`SELECT contact_id, audience, covers, jsonb_array_length(data) AS statements, model, tokens_in, tokens_out FROM cohort_digests ${where}`, args),
    facts: Number((await q(`SELECT count(*)::int AS n FROM source_facts ${where}`, args))[0].n),
    reads: digestReadsForTests(),
    usage: llmUsage(),
    pipeline: PIPELINE(),
  });
}

/** {clear: contactId} empties that contact's cache; {digestMin: n|null} sets the digest threshold; {resetReads: true}. */
export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  try {
    const body = (await req.json()) as { clear?: string; digestMin?: number | null; resetReads?: boolean; resetUsage?: boolean };
    if (body.resetUsage) llmUsage(true);
    if (body.clear) {
      for (const t of ["source_facts", "source_extractions", "cohort_digests"]) await q(`DELETE FROM ${t} WHERE contact_id = $1`, [body.clear]);
    }
    if (body.digestMin !== undefined) setDigestMinForTests(body.digestMin);
    if (body.resetReads) digestReadsForTests(true);
    return json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
