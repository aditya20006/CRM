import { fail, json, viewerOf } from "@/lib/api";
import { activity } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return json(await activity(id, viewerOf(req)));
  } catch (err) {
    return fail(err, 500);
  }
}
