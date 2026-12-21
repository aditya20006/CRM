"use client";

import clsx from "clsx";
import { useEffect, useMemo, useRef } from "react";
import useSWR from "swr";
import { Lock, Mail, Mic, StickyNote, X } from "lucide-react";
import { fetcher, formatDateTime, useViewer } from "@/lib/client";
import { IconButton, Spinner } from "./ui";
import type { SourceDetail } from "./types";
import type { SourceRequest } from "./profile-view";
import { highlight } from "@/lib/highlight";

export function SourceDrawer({ request, onClose }: { request: SourceRequest | null; onClose: () => void }) {
  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, onClose]);

  if (!request) return null;
  const n = request.refs.length;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button aria-label="Close sources" className="absolute inset-0 bg-overlay" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Sources"
        className="relative flex h-full w-full max-w-[480px] flex-col border-l border-border bg-bg shadow-2xl"
      >
        <div className="flex items-start gap-3 border-b border-border bg-surface px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-subtle">
              Where this comes from · {n} {n === 1 ? "source" : "sources"}
            </p>
            <p className="mt-1 text-[15px] leading-snug text-text">{request.title}</p>
          </div>
          <IconButton label="Close" onClick={onClose} className="-mr-1.5">
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="scroll-thin flex-1 space-y-4 overflow-y-auto p-5">
          {request.refs.map((ref) => (
            <SourceCard key={ref} sourceRef={ref} query={request.query} contactId={request.contactId} />
          ))}
        </div>
      </aside>
    </div>
  );
}

const TYPE = {
  email: { Icon: Mail, label: "Email" },
  transcript: { Icon: Mic, label: "Meeting" },
  note: { Icon: StickyNote, label: "Teammate note" },
} as const;

export function SourceCard({ sourceRef, query, contactId }: { sourceRef: string; query: string; contactId?: string }) {
  const { viewerId } = useViewer();
  const { data, error } = useSWR<SourceDetail>(
    `/api/sources?ref=${encodeURIComponent(sourceRef)}&viewer=${viewerId}${contactId ? `&contact=${encodeURIComponent(contactId)}` : ""}`,
    fetcher,
  );

  if (error) return <p className="text-[13px] text-danger">{error.message}</p>;
  if (!data)
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-surface p-4 text-[13px] text-muted">
        <Spinner className="size-3.5" /> Loading
      </div>
    );

  const { Icon, label } = TYPE[data.type];
  if (data.restricted) return <RestrictedCard data={data} />;
  const from = data.meta.find((m) => m.label === "From")?.value.replace(/\s*<.*>$/, "");

  return (
    <article className="overflow-hidden rounded-xl border border-border bg-surface">
      <header className="border-b border-border px-4 py-3">
        <p className="flex items-center gap-1.5 text-[12px] font-medium text-subtle">
          <Icon className="size-3.5" />
          {label}
          {data.date && <span className="font-normal">· {formatDateTime(data.date)}</span>}
        </p>
        <h3 className="mt-1 text-[14px] font-semibold leading-snug text-text">{data.title}</h3>
        {from && <p className="mt-0.5 text-[13px] text-muted">From {from}</p>}
      </header>

      <div className="px-4 py-3">
        {data.deleted && (
          <p className="mb-2 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">This note has since been deleted.</p>
        )}
        {data.context ? (
          <div className="space-y-1">
            {data.context.map((l) => (
              <div
                key={l.ordinal}
                className={clsx("rounded-md px-3 py-2 text-[13px]", l.focus ? "bg-accent-soft text-text" : "text-muted")}
              >
                <span className="font-medium text-text">{l.speaker}</span>
                <p className="mt-0.5 leading-relaxed">{l.text}</p>
              </div>
            ))}
            {data.speakerNote && <p className="px-3 pt-1 text-[12px] text-subtle">{data.speakerNote}</p>}
          </div>
        ) : (
          <HighlightedBody body={data.body ?? ""} query={query} />
        )}
      </div>
    </article>
  );
}

/** A team-profile citation the reader can't open: what it is, when and whose, never its text. */
function RestrictedCard({ data }: { data: SourceDetail }) {
  const { Icon, label } = TYPE[data.type];
  const ask = data.owners.length ? data.owners.map((o) => o.split(" ")[0]).join(" or ") : "its owner";
  return (
    <article className="overflow-hidden rounded-xl border border-dashed border-border-strong bg-surface">
      <header className="px-4 py-3">
        <p className="flex items-center gap-1.5 text-[12px] font-medium text-subtle">
          <Icon className="size-3.5" />
          {label}
          {data.date && <span className="font-normal">· {formatDateTime(data.date)}</span>}
        </p>
        <h3 className="mt-1 flex items-center gap-1.5 text-[14px] font-semibold leading-snug text-text">
          <Lock className="size-3.5 shrink-0 text-subtle" aria-hidden />
          {data.title}
        </h3>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">
          You don&apos;t have access to this source, so its text isn&apos;t shown. Ask {ask} if you need the details.
        </p>
      </header>
    </article>
  );
}

function HighlightedBody({ body, query }: { body: string; query: string }) {
  const segs = useMemo(() => highlight(body, query), [body, query]);
  const box = useRef<HTMLDivElement>(null);
  const hasHit = segs.some((s) => s.hit);
  useEffect(() => {
    // Scroll the passage into view inside this card only.
    const el = box.current;
    const mark = el?.querySelector("mark");
    if (el && mark) el.scrollTop = Math.max(0, (mark as HTMLElement).offsetTop - 40);
  }, [segs]);
  return (
    <>
      {hasHit && <p className="mb-2 text-[12px] font-medium text-subtle">The relevant part is highlighted.</p>}
      <div ref={box} className="relative max-h-80 overflow-y-auto text-[13px] leading-relaxed text-muted">
        {segs.map((s, i) => (
          <span key={i}>
            {s.hit ? <mark className="rounded bg-accent-soft px-0.5 font-medium text-text">{s.text}</mark> : s.text}
            {s.br ? <br /> : " "}
          </span>
        ))}
      </div>
    </>
  );
}

