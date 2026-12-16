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

/** The signed-in teammate. Set by proxy.ts from the verified session cookie. */
export function viewerOf(req: Request) {
  const id = req.headers.get("x-viewer");
  if (!id) throw new Error("Not signed in.");
  return id;
}

/** Builds several contacts side by side after the response is sent (used after a reset). */
export function scheduleParallel(contactIds: string[]) {
  const unique = [...new Set(contactIds)];
  if (!unique.length) return;
  after(() => Promise.allSettled(unique.map((id) => processContact(id))));
}

/** Runs the agent for these contacts after the response is sent. */
export function schedule(contactIds: string[], debounceMs?: number) {
  const unique = [...new Set(contactIds)];
  if (!unique.length) return;
  after(async () => {
    for (const id of unique) await processContact(id, { debounceMs });
  });
}
