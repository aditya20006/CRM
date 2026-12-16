import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const viewerId = (await headers()).get("x-viewer");
  if (!viewerId) redirect(`/login?next=/contacts/${id}`);
  return <Workspace contactId={id} viewerId={viewerId} />;
}
