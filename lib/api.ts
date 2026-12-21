import { after, NextResponse } from "next/server";
import { processProfile, type Pair } from "./agent";
import { TEAM } from "./visibility";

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

/** At most this many profiles call the model at once, so a full rebuild stays under per-minute limits. */
const CONCURRENCY = 3;
async function runPool<T>(items: T[], fn: (item: T) => Promise<unknown>) {
  const queue = [...items];
  await Promise.allSettled(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item).catch(() => {});
    }),
  );
}

const uniq = (pairs: Pair[]) => [...new Map(pairs.map((p) => [`${p.contactId}:${p.viewerId}`, p])).values()];

/** Builds several (contact, viewer) profiles side by side after the response is sent. */
export function scheduleParallel(pairs: Pair[]) {
  const list = uniq(pairs);
  if (!list.length) return;
  after(() => runPool(list, (p) => processProfile(p)));
}

/**
 * Runs the agent for exactly these (contact, viewer) profiles after the response
 * is sent. Different profiles run side by side; each one debounces its own burst.
 */
export function schedule(pairs: Pair[], debounceMs?: number) {
  // New activity for anyone also updates the shared team profile of that contact.
  const list = uniq([...pairs, ...pairs.map((p) => ({ contactId: p.contactId, viewerId: TEAM }))]);
  if (!list.length) return;
  after(() => runPool(list, (p) => processProfile(p, { debounceMs })));
}
