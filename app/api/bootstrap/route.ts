import { q } from "@/lib/db";
import { fail, json } from "@/lib/api";
import { listContacts } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [users, contacts] = await Promise.all([q(`SELECT id, name, email, role FROM users ORDER BY name`), listContacts()]);
    return json({ users, contacts });
  } catch (err) {
    return fail(err, 500);
  }
}
