import { fail, json, viewerOf } from "@/lib/api";
import { calendar } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    return json(await calendar(viewerOf(req)));
  } catch (err) {
    return fail(err, 500);
  }
}