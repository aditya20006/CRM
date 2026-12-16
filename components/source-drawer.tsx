"use client";

import clsx from "clsx";
import { useEffect } from "react";
import useSWR from "swr";
import { Lock, Mail, Mic, StickyNote, X } from "lucide-react";
import { fetcher, formatDateTime, useViewer } from "@/lib/client";
import { IconButton, Spinner } from "./ui";
import type { SourceDetail } from "./types";
import type { SourceRequest } from "./profile-view";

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
            <SourceCard key={ref} sourceRef={ref} />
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

function SourceCard({ sourceRef }: { sourceRef: string }) {
  const { viewerId } = useViewer();
  const { data, error } = useSWR<SourceDetail>(`/api/sources?ref=${encodeURIComponent(sourceRef)}&viewer=${viewerId}`, fetcher);

  if (error) return <p className="text-[13px] text-danger">{error.message}</p>;
  if (!data)
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-surface p-4 text-[13px] text-muted">
        <Spinner className="size-3.5" /> Loading
      </div>
    );

  const { Icon, label } = TYPE[data.type];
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
        {from && data.accessible && <p className="mt-0.5 text-[13px] text-muted">From {from}</p>}
      </header>

      <div className="px-4 py-3">
        {data.deleted && (
          <p className="mb-2 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">This note has since been deleted.</p>
        )}
        {!data.accessible ? (
          <p className="flex items-start gap-2 text-[13px] text-muted">
            <Lock className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {data.type === "email"
                ? `Private to ${names(data.owners)}. You can see it supports this, but not what it says.`
                : data.type === "note"
                  ? `Private note by ${data.owners[0]}.`
                  : `Only attendees (${names(data.owners)}) can open this recording.`}
            </span>
          </p>
        ) : data.context ? (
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
          <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[13px] leading-relaxed text-text">{data.body}</p>
        )}
      </div>
    </article>
  );
}

function names(list: string[]) {
  if (list.length <= 1) return list[0] ?? "another teammate";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}
