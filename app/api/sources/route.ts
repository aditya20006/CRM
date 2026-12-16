import { fail, json, viewerOf } from "@/lib/api";
import { ready } from "@/lib/db";
import { getSourceDetail } from "@/lib/evidence";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await ready();
    const ref = new URL(req.url).searchParams.get("ref");
    if (!ref) return json({ error: "Missing ref" }, 400);
    const detail = await getSourceDetail(ref, viewerOf(req));
    if (!detail) return json({ error: "Source not found" }, 404);
    return json(detail);
  } catch (err) {
    return fail(err, 500);
  }
}
