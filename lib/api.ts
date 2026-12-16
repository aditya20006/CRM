import { after, NextResponse } from "next/server";
import { processContact } from "./agent";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function fail(err: unknown, status = 400) {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[api]", message);
  return json({ error: message }, status);
}

export function viewerOf(req: Request) {
  return req.headers.get("x-viewer") || new URL(req.url).searchParams.get("viewer") || "user_priya";
}

/** Runs the agent for these contacts after the response is sent. */
export function schedule(contactIds: string[], debounceMs?: number) {
  const unique = [...new Set(contactIds)];
  if (!unique.length) return;
  after(async () => {
    for (const id of unique) await processContact(id, { debounceMs });
  });
}
