import { q } from "@/lib/db";
import { fail, json, viewerOf } from "@/lib/api";
import { listContacts } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const [users, contacts] = await Promise.all([q(`SELECT id, name, email, role FROM users ORDER BY name`), listContacts(viewerOf(req))]);
    return json({ users, contacts });
  } catch (err) {
    return fail(err, 500);
  }
}
