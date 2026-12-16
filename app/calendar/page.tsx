import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";

export default async function CalendarPage() {
  const viewerId = (await headers()).get("x-viewer");
  if (!viewerId) redirect("/login?next=/calendar");
  return <Workspace contactId={null} viewerId={viewerId} />;
}
