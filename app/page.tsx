import { redirect } from "next/navigation";
import { q1 } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Home() {
  const first = await q1<{ id: string }>(`SELECT id FROM contacts ORDER BY sort LIMIT 1`);
  redirect(first ? `/contacts/${first.id}` : "/contacts/contact_marcus");
}
