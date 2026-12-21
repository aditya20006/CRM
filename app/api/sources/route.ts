import { fail, json, viewerOf } from "@/lib/api";
import { ready } from "@/lib/db";
import { getSourceDetail, restrictedSource } from "@/lib/evidence";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await ready();
    const url = new URL(req.url);
    const ref = url.searchParams.get("ref");
    if (!ref) return json({ error: "Missing ref" }, 400);
    const detail = await getSourceDetail(ref, viewerOf(req));
    if (detail) return json(detail);
    // A team-profile citation the reader can't open: metadata only, never the text.
    const contact = url.searchParams.get("contact");
    const meta = contact ? await restrictedSource(ref, contact) : null;
    if (!meta) return json({ error: "Source not found" }, 404);
    return json({ ref, type: meta.type, restricted: true, owners: meta.owners, title: meta.label, date: meta.date, meta: [] });
  } catch (err) {
    return fail(err, 500);
  }
}
