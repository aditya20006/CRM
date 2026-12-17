"use client";

import clsx from "clsx";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { fetcher } from "@/lib/client";
import { Button, IconButton, Spinner } from "./ui";
import { SourceCard } from "./source-drawer";

type Kind = "away" | "meeting" | "deadline";

interface CalItem {
  id: string;
  title: string;
  start: string;
  end: string | null;
  time: string | null;
  detail?: string | null;
  kind: Kind;
  sources: string[];
  confidential?: boolean;
  contactId: string;
  contactName: string;
  company: string;
}

const KIND: Record<Kind, { label: string; pill: string; dot: string }> = {
  away: { label: "Away", pill: "bg-surface-2 text-muted ring-1 ring-inset ring-border", dot: "bg-subtle" },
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

export function CalendarView() {
  const { data, error } = useSWR<{ events: CalItem[]; building: number; failed: string[] }>("/api/calendar", fetcher, {
    refreshInterval: (d) => (d?.building ? 3000 : 20000),
  });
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
  const monthStart = ymd(cursor);
  const monthEnd = ymd(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0));
  const monthEvents = events.filter((e) => e.start <= monthEnd && (e.end ?? e.start) >= monthStart);
  const monthLabel = cursor.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const shift = (n: number) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + n, 1));

  return (
    <div>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text">Calendar</h1>
          <p className="mt-1 text-[14px] text-muted">
            When clients are away, what&apos;s booked, and deadlines they set, from the emails and meetings you were part of.
          </p>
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

      {data && data.building > 0 && (
        <p className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-[13px] text-muted">
          <Spinner className="size-3.5" />
          Reading emails and meetings for {data.building} {data.building === 1 ? "contact" : "contacts"}. Entries appear here as
          each one finishes, usually within a minute or two.
        </p>
      )}

      {data && data.failed.length > 0 && (
        <p className="mt-4 rounded-lg border border-border bg-warn-soft px-4 py-2.5 text-[13px] text-warn">
          Couldn&apos;t read the latest activity for {data.failed.join(", ")}. Open the contact and choose Try again.
        </p>
      )}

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
                <div key={d} className="px-2 py-1.5 text-[12px] font-medium text-subtle">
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
                      "min-h-[80px] border-border p-1",
                      i % 7 !== 6 && "border-r",
                      i < 35 && "border-b",
                      !inMonth && "bg-bg/60",
                    )}
                  >
                    <span
                      className={clsx(
                        "inline-flex size-5 items-center justify-center rounded-full text-[11px]",
                        key === today ? "bg-accent font-semibold text-white" : inMonth ? "text-text" : "text-subtle",
                      )}
                    >
                      {d.getDate()}
                    </span>
                    <div className="mt-0.5 space-y-0.5">
                      {items.slice(0, 2).map((e) => (
                        <button
                          key={e.contactId + e.id}
                          onClick={() => setSelected(e)}
                          title={`${e.contactName}: ${e.title}`}
                          className={clsx(
                            "block w-full truncate rounded px-1.5 py-px text-left text-[11.5px] font-medium",
                            KIND[e.kind].pill,
                            selected?.id === e.id && selected.contactId === e.contactId && "ring-2 ring-ring/40",
                          )}
                        >
                          {e.contactName.split(" ")[0]} · {e.title}
                        </button>
                      ))}
                      {items.length > 2 && (
                        <p
                          className="truncate px-1.5 text-[11px] text-subtle"
                          title={items.slice(2).map((e) => `${e.contactName}: ${e.title}`).join("\n")}
                        >
                          +{items.length - 2} more
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Month list (phones): the grid is too small to read there */}
          <MonthList events={monthEvents} onSelect={setSelected} />

          {selected && <EventDetail event={selected} onClose={() => setSelected(null)} />}

          <section className="mt-6">
            <h2 className="text-[15px] font-semibold text-text">Upcoming</h2>
            {upcoming.length === 0 ? (
              <p className="mt-2 text-[14px] text-subtle">Nothing coming up.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border rounded-xl border border-border bg-surface">
                {upcoming.map((e) => (
                  <li key={e.contactId + e.id}>
                    <button
                      onClick={() => setSelected(e)}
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

function EventDetail({ event, onClose }: { event: CalItem; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const n = event.sources.length;
  const query = `${event.title} ${event.detail ?? ""} ${event.time ?? ""}`;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <button aria-label="Close" className="absolute inset-0 bg-overlay" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={event.title}
        className="relative flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-bg shadow-2xl"
      >
        <div className="flex items-start gap-3 border-b border-border bg-surface px-5 py-4">
          <span className={clsx("mt-2 size-2.5 shrink-0 rounded-full", KIND[event.kind].dot)} />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-medium text-subtle">
              {KIND[event.kind].label} · {event.contactName}, {event.company}
              {event.confidential && <span className="text-warn"> · Confidential</span>}
            </p>
            <h3 className="mt-0.5 text-[17px] font-semibold leading-snug text-text">{event.title}</h3>
            <p className="mt-0.5 text-[14px] text-muted">{formatRange(event)}</p>
          </div>
          <IconButton label="Close" onClick={onClose} className="-mr-1.5">
            <X className="size-4" />
          </IconButton>
        </div>

        <div className="scroll-thin flex-1 space-y-4 overflow-y-auto p-5">
          {event.detail && (
            <section>
              <h4 className="text-[12px] font-medium text-subtle">What happened</h4>
              <p className="mt-1 text-[14px] leading-relaxed text-text">{event.detail}</p>
            </section>
          )}
          <section>
            <h4 className="text-[12px] font-medium text-subtle">
              {n ? `Where this comes from · ${n} ${n === 1 ? "source" : "sources"}` : "Where this comes from"}
            </h4>
            {n === 0 ? (
              <p className="mt-1 text-[13px] text-muted">
                It comes from a conversation you weren&apos;t part of, so the source isn&apos;t shown to you.
              </p>
            ) : (
              <div className="mt-2 space-y-3">
                {event.sources.map((ref) => (
                  <SourceCard key={ref} sourceRef={ref} query={query} />
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="border-t border-border bg-surface px-5 py-3 text-right">
          <Link href={`/contacts/${event.contactId}`} className="text-[13px] font-medium text-muted hover:text-text">
            Open {event.contactName.split(" ")[0]}&apos;s profile
          </Link>
        </div>
      </div>
    </div>
  );
}
function MonthList({ events, onSelect }: { events: CalItem[]; onSelect: (e: CalItem) => void }) {
  return (
    <section className="mt-4 md:hidden">
      {events.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface px-4 py-3 text-[14px] text-subtle">Nothing this month.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {events.map((e) => (
            <li key={e.contactId + e.id}>
              <button onClick={() => onSelect(e)} className="flex w-full items-start gap-3 px-4 py-3 text-left">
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
  );
}