import { fail, json, viewerOf } from "@/lib/api";
import { buildEvidence, getContact } from "@/lib/evidence";

export const dynamic = "force-dynamic";

/** Development aid: shows exactly what the model receives for the signed-in teammate's full build. */
export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  try {
    const id = new URL(req.url).searchParams.get("contact") || "contact_marcus";
    const contact = await getContact(id);
    if (!contact) return json({ error: "Not found" }, 404);
    const pack = await buildEvidence(contact, viewerOf(req));
    return new Response(
      `chars=${pack.text.length} approxTokens=${Math.round(pack.text.length / 4)} counts=${JSON.stringify(pack.counts)}\n\n${pack.text}`,
      { headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  } catch (err) {
    return fail(err, 500);
  }
}
