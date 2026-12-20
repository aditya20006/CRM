import { fail, json, viewerOf } from "@/lib/api";
import { getVisibleContext } from "@/lib/visibility";

export const dynamic = "force-dynamic";

/** Development aid: the visibility gate's output for the signed-in teammate and one contact. */
export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") return json({ error: "Not found" }, 404);
  try {
    const contact = new URL(req.url).searchParams.get("contact") || "contact_marcus";
    return json(await getVisibleContext(viewerOf(req), contact));
  } catch (err) {
    return fail(err, 500);
  }
}
