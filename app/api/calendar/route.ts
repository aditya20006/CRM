import { fail, json, scheduleParallel, viewerOf } from "@/lib/api";
import { calendar, shouldProcess } from "@/lib/queries";
import { q } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  try {
    const viewer = viewerOf(req);
    // Profiles are built on demand; the calendar needs all of them, so start any that are missing.
    const ids = (await q(`SELECT id FROM contacts`)).map((r) => r.id as string);
    const todo = [];
    for (const id of ids) {
      const pair = { contactId: id, viewerId: viewer };
      if (await shouldProcess(pair)) todo.push(pair);
    }
    scheduleParallel(todo);
    return json(await calendar(viewer));
  } catch (err) {
    return fail(err, 500);
  }
}