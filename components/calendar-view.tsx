"use client";

import clsx from "clsx";
import Link from "next/link";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { fetcher } from "@/lib/client";
import { Button, IconButton, Spinner } from "./ui";
import type { SourceRequest } from "./profile-view";

type Kind = "away" | "meeting" | "deadline";

interface CalItem {
  id: string;
  title: string;
  start: string;
  end: string | null;
  time: string | null;
  kind: Kind;
  sources: string[];
  confidential?: boolean;
  contactId: string;
  contactName: string;
  company: string;
}

const KIND: Record<Kind, { label: string; pill: string; dot: string }> = {
  away: { label: "Away", pill: "bg-warn-soft text-warn", dot: "bg-warn" },
  meeting: { label: "Meeting", pill: "bg-accent-soft text-accent", dot: "bg-accent" },
  deadline: { label: "Deadline", pill: "bg-danger-soft text-danger", dot: "bg-danger" },
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Local YYYY-MM-DD, so a day never shifts with the timezone. */
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};

const covers = (e: CalItem, day: string) => e.start <= day && (e.end ?? e.start) >= day;

function formatRange(e: CalItem) {
  const opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", year: "numeric" };
  const a = parse(e.start).toLocaleDateString("en-US", opts);
  const b = e.end ? ` – ${parse(e.end).toLocaleDateString("en-US", opts)}` : "";
  return `${a}${b}${e.time ? ` · ${e.time}` : ""}`;
}

export function CalendarView({ onOpenSources }: { onOpenSources: (req: SourceRequest) => void }) {
  const { data, error } = useSWR<{ events: CalItem[] }>("/api/calendar", fetcher, { refreshInterval: 20000 });
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [contact, setContact] = useState<string>("all");
  const [selected, setSelected] = useState<CalItem | null>(null);
  const today = ymd(new Date());

  const events = useMemo(
    () => (data?.events ?? []).filter((e) => contact === "all" || e.contactId === contact),
    [data, contact],
  );
  const contacts = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of data?.events ?? []) m.set(e.contactId, e.contactName);
    return [...m.entries()];
  }, [data]);

  // Six-week grid starting on the Monday on or before the 1st.
  const days = useMemo(() => {
    const first = new Date(cursor);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset);
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [cursor]);

  const upcoming = events.filter((e) => (e.end ?? e.start) >= today).slice(0, 8);
  const monthLabel = cursor.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const shift = (n: number) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + n, 1));

  return (
    <div>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Calendar</h1>
          <p className="mt-1 text-[14px] text-muted">When clients are away, what&apos;s booked, and deadlines they set.</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={() => setCursor(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
            Today
          </Button>
          <IconButton label="Previous month" onClick={() => shift(-1)} className="border border-border bg-surface">
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton label="Next month" onClick={() => shift(1)} className="border border-border bg-surface">
            <ChevronRight className="size-4" />
          </IconButton>
          <span className="ml-2 min-w-[9.5rem] text-[15px] font-semibold text-text">{monthLabel}</span>
        </div>
      </header>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Contact">
          {[["all", "Everyone"] as [string, string], ...contacts].map(([id, name]) => (
            <button
              key={id}
              role="radio"
              aria-checked={contact === id}
              onClick={() => setContact(id)}
              className={clsx(
                "h-7 rounded-full border px-3 text-[13px] font-medium transition-colors",
                contact === id ? "border-text bg-text text-bg" : "border-border text-muted hover:text-text",
              )}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 text-[12px] text-muted">
          {(Object.keys(KIND) as Kind[]).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className={clsx("size-2 rounded-full", KIND[k].dot)} />
              {KIND[k].label}
            </span>
          ))}
        </div>
      </div>

      {error ? (
        <p className="mt-6 text-[14px] text-danger">{error.message}</p>
      ) : !data ? (
        <p className="mt-6 flex items-center gap-2 text-[14px] text-muted">
          <Spinner className="size-4" /> Loading
        </p>
      ) : (
        <>
          {/* Month grid (tablet and up) */}
          <div className="mt-4 hidden overflow-hidden rounded-xl border border-border bg-surface md:block">
            <div className="grid grid-cols-7 border-b border-border">
              {WEEKDAYS.map((d) => (
                <div key={d} className="px-2 py-2 text-[12px] font-medium text-subtle">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {days.map((d, i) => {
                const key = ymd(d);
                const inMonth = d.getMonth() === cursor.getMonth();
                const items = events.filter((e) => covers(e, key));
                return (
                  <div
                    key={key}
                    className={clsx(
                      "min-h-[104px] border-border p-1.5",
                      i % 7 !== 6 && "border-r",
                      i < 35 && "border-b",
                      !inMonth && "bg-bg/60",
                    )}
                  >
                    <span
                      className={clsx(
                        "inline-flex size-6 items-center justify-center rounded-full text-[12px]",
                        key === today ? "bg-accent font-semibold text-white" : inMonth ? "text-text" : "text-subtle",
                      )}
                    >
                      {d.getDate()}
                    </span>
                    <div className="mt-1 space-y-1">
                      {items.slice(0, 3).map((e) => (
                        <button
                          key={e.contactId + e.id}
                          onClick={() => setSelected(e)}
                          title={`${e.contactName}: ${e.title}`}
                          className={clsx(
                            "block w-full truncate rounded px-1.5 py-0.5 text-left text-[12px] font-medium",
                            KIND[e.kind].pill,
                            selected?.id === e.id && selected.contactId === e.contactId && "ring-2 ring-ring/40",
                          )}
                        >
                          {e.contactName.split(" ")[0]} · {e.title}
                        </button>
                      ))}
                      {items.length > 3 && <p className="px-1.5 text-[11px] text-subtle">+{items.length - 3} more</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {selected && (
            <EventDetail event={selected} onClose={() => setSelected(null)} onOpenSources={onOpenSources} />
          )}

          <section className="mt-6">
            <h2 className="text-[15px] font-semibold text-text">Upcoming</h2>
            {upcoming.length === 0 ? (
              <p className="mt-2 text-[14px] text-subtle">Nothing coming up.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border rounded-xl border border-border bg-surface">
                {upcoming.map((e) => (
                  <li key={e.contactId + e.id}>
                    <button
                      onClick={() => {
                        setSelected(e);
                        setCursor(new Date(parse(e.start).getFullYear(), parse(e.start).getMonth(), 1));
                      }}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-2/60"
                    >
                      <span className={clsx("mt-1.5 size-2 shrink-0 rounded-full", KIND[e.kind].dot)} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium text-text">
                          {e.contactName} · {e.title}
                        </span>
                        <span className="block text-[13px] text-subtle">{formatRange(e)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function EventDetail({
  event,
  onClose,
  onOpenSources,
}: {
  event: CalItem;
  onClose: () => void;
  onOpenSources: (req: SourceRequest) => void;
}) {
  const n = event.sources.length;
  return (
    <div className="mt-4 flex items-start gap-3 rounded-xl border border-border bg-surface px-5 py-4">
      <span className={clsx("mt-2 size-2.5 shrink-0 rounded-full", KIND[event.kind].dot)} />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-subtle">
          {KIND[event.kind].label}
          {event.confidential && <span className="text-warn"> · Confidential</span>}
        </p>
        <h3 className="mt-0.5 text-[16px] font-semibold text-text">{event.title}</h3>
        <p className="mt-0.5 text-[14px] text-muted">{formatRange(event)}</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <Link href={`/contacts/${event.contactId}`} className="font-medium text-accent hover:underline">
            {event.contactName}, {event.company}
          </Link>
          {n > 0 && (
            <button
              onClick={() =>
                onOpenSources({ title: `${event.title} · ${formatRange(event)}`, refs: event.sources, query: event.title })
              }
              className="font-medium text-muted underline decoration-border-strong underline-offset-2 hover:text-text"
            >
              {n} {n === 1 ? "source" : "sources"}
            </button>
          )}
        </p>
      </div>
      <IconButton label="Close" onClick={onClose} className="-mr-1.5">
        <X className="size-4" />
      </IconButton>
    </div>
  );
}
