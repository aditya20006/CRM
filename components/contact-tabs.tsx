"use client";

import clsx from "clsx";
import { useState } from "react";
import useSWR from "swr";
import { CircleAlert, Lock, Mail, Mic, PencilLine, RefreshCw, StickyNote, Trash2 } from "lucide-react";
import { api, fetcher, fmtTokens, formatDate, formatDateTime, timeAgo, useViewer } from "@/lib/client";
import { SECTION_META } from "@/lib/types";
import { Button, IconButton, Spinner, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { ActivityData, ChangeRow, NoteRow, VersionRow } from "./types";

const KIND_ICON: Record<string, typeof Mail> = {
  email_added: Mail,
  transcript_added: Mic,
  note_added: StickyNote,
  note_updated: PencilLine,
  note_deleted: Trash2,
  rebuild: RefreshCw,
};

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

type Item = { at: string; kind: "version"; v: VersionRow } | { at: string; kind: "change"; c: ChangeRow };

export function HistoryTab({ contactId, working, onChanged }: { contactId: string; working: boolean; onChanged: () => void }) {
  const { data, error } = useSWR<ActivityData>(`/api/contacts/${contactId}/activity`, fetcher, {
    refreshInterval: working ? 1500 : 10000,
  });
  if (error) return <p className="text-[14px] text-danger">{error.message}</p>;
  if (!data) return <Loading />;

  const inVersion = new Set(data.versions.flatMap((v) => (v.trigger ?? []).map((t) => t.id)));
  const items: Item[] = [
    ...data.versions.map((v) => ({ at: v.created_at, kind: "version" as const, v })),
    ...data.changes
      .filter((c) => !inVersion.has(c.id) && c.kind !== "rebuild")
      .map((c) => ({ at: c.processed_at ?? c.created_at, kind: "change" as const, c })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  if (!items.length) return <p className="text-[14px] text-subtle">Nothing yet.</p>;

  return (
    <div>
      <ol className="space-y-4">
        {items.map((it) =>
          it.kind === "version" ? (
            <VersionCard key={`v${it.v.id}`} v={it.v} />
          ) : (
            <ChangeRowItem key={`c${it.c.id}`} c={it.c} contactId={contactId} onChanged={onChanged} />
          ),
        )}
      </ol>
      {data.totals.calls > 0 && (
        <p className="mt-6 text-[13px] text-subtle">
          {data.totals.calls} model {data.totals.calls === 1 ? "call" : "calls"} for this contact,{" "}
          {fmtTokens(data.totals.tokens_in + data.totals.tokens_out)} tokens in total.
        </p>
      )}
    </div>
  );
}

function VersionCard({ v }: { v: VersionRow }) {
  const isBuild = v.mode === "build";
  const [open, setOpen] = useState(!isBuild);
  const d = v.diff;
  const count = d ? d.added.length + d.updated.length + d.removed.length + (d.eventsAdded?.length ?? 0) + (d.eventsRemoved?.length ?? 0) : 0;

  return (
    <li className="rounded-xl border border-border bg-surface px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-[15px] font-semibold text-text">
          {isBuild ? "Profile created" : v.mode === "noop" ? "Reviewed, no changes" : "Profile updated"}
        </h3>
        <span className="text-[13px] text-subtle" title={formatDateTime(v.created_at)}>
          {timeAgo(v.created_at)}
        </span>
      </div>
      {v.summary && <p className="mt-1 text-[14px] leading-relaxed text-muted">{v.summary}</p>}

      {!isBuild && v.trigger && v.trigger.length > 0 && (
        <div className="mt-3">
          <p className="text-[13px] font-medium text-subtle">Triggered by</p>
          <ul className="mt-1 space-y-1">
            {v.trigger.map((t) => {
              const Icon = KIND_ICON[t.kind] ?? RefreshCw;
              return (
                <li key={t.id} className="flex items-center gap-2 text-[14px] text-text">
                  <Icon className="size-3.5 shrink-0 text-subtle" />
                  <span className="truncate">{t.label}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {d && count > 0 && (
        <div className="mt-3">
          {isBuild && (
            <button className="text-[13px] font-medium text-accent hover:underline" onClick={() => setOpen((o) => !o)}>
              {open ? "Hide details" : "Show details"}
            </button>
          )}
          {open && (
            <ul className="mt-2 space-y-3 border-t border-border pt-3">
              {d.added.map((a, i) => (
                <DiffItem key={`a${i}`} tone="added" section={a.section}>
                  {a.text}
                </DiffItem>
              ))}
              {d.updated.map((u, i) => (
                <DiffItem key={`u${i}`} tone="changed" section={u.section}>
                  <span className="block">{u.after}</span>
                  <span className="mt-1 block text-[13px] text-subtle">
                    Was: <span className="line-through decoration-border-strong">{u.before}</span>
                  </span>
                </DiffItem>
              ))}
              {(d.eventsAdded ?? []).map((e, i) => (
                <DiffItem key={`ea${i}`} tone="added" label="Calendar">
                  {e.title} <span className="text-muted">· {formatWhen(e.when)}</span>
                </DiffItem>
              ))}
              {(d.eventsRemoved ?? []).map((e, i) => (
                <DiffItem key={`er${i}`} tone="removed" label="Calendar">
                  <span className="block text-muted line-through decoration-border-strong">
                    {e.title} · {formatWhen(e.when)}
                  </span>
                  {e.reason && <span className="mt-1 block text-[13px] text-subtle">{e.reason}</span>}
                </DiffItem>
              ))}
              {d.removed.map((r, i) => (
                <DiffItem key={`r${i}`} tone="removed" section={r.section}>
                  <span className="block text-muted line-through decoration-border-strong">{r.text}</span>
                  {r.reason && <span className="mt-1 block text-[13px] text-subtle">{r.reason}</span>}
                </DiffItem>
              ))}
            </ul>
          )}
        </div>
      )}

      <p className="mt-3 text-[12px] text-subtle">
        {v.model ? `${fmtTokens(v.tokens_in + v.tokens_out)} tokens` : "No model call"}
        {v.duration_ms ? ` · ${(v.duration_ms / 1000).toFixed(0)}s` : ""}
      </p>
    </li>
  );
}

const TONE = {
  added: { label: "Added", cls: "bg-success-soft text-success" },
  changed: { label: "Changed", cls: "bg-accent-soft text-accent" },
  removed: { label: "Removed", cls: "bg-danger-soft text-danger" },
} as const;

function DiffItem({
  tone,
  section,
  label,
  children,
}: {
  tone: keyof typeof TONE;
  section?: keyof typeof SECTION_META;
  label?: string;
  children: React.ReactNode;
}) {
  const t = TONE[tone];
  return (
    <li className="text-[14px] leading-relaxed text-text">
      <p className="mb-1 flex items-center gap-2 text-[12px]">
        <span className={clsx("rounded px-1.5 py-0.5 font-semibold", t.cls)}>{t.label}</span>
        <span className="text-subtle">{label ?? (section ? SECTION_META[section]?.title ?? section : "")}</span>
      </p>
      {children}
    </li>
  );
}

function ChangeRowItem({ c, contactId, onChanged }: { c: ChangeRow; contactId: string; onChanged: () => void }) {
  const Icon = KIND_ICON[c.kind] ?? RefreshCw;
  const toast = useToast();
  const status =
    c.status === "pending"
      ? "Waiting to be processed"
      : c.status === "processing"
        ? "Updating the profile…"
        : c.status === "failed"
          ? c.detail ?? "Failed"
          : c.detail ?? "Reviewed";
  return (
    <li className="flex items-start gap-3 px-1">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted">
        {c.status === "processing" ? (
          <Spinner className="size-3.5" />
        ) : c.status === "failed" ? (
          <CircleAlert className="size-3.5 text-danger" />
        ) : (
          <Icon className="size-3.5" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] text-text">{c.label}</p>
        <p className={clsx("mt-0.5 break-words text-[13px]", c.status === "failed" ? "text-danger" : "text-subtle")}>
          {status} · {timeAgo(c.processed_at ?? c.created_at)}
        </p>
        {c.status === "failed" && (
          <Button
            size="sm"
            className="mt-2"
            onClick={async () => {
              try {
                await api(`/api/contacts/${contactId}/actions`, { json: { action: "retry" } });
                onChanged();
              } catch (e) {
                toast((e as Error).message, "error");
              }
            }}
          >
            Retry
          </Button>
        )}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Notes                                                               */
/* ------------------------------------------------------------------ */

export function NotesTab({
  contactId,
  firstName,
  working,
  onChanged,
}: {
  contactId: string;
  firstName: string;
  working: boolean;
  onChanged: () => void;
}) {
  const { viewerId } = useViewer();
  const { data, mutate } = useSWR<{ notes: NoteRow[] }>(`/api/contacts/${contactId}/notes?viewer=${viewerId}`, fetcher, {
    refreshInterval: working ? 3000 : 15000,
  });
  const [text, setText] = useState("");
  const [isCorrection, setIsCorrection] = useState(false);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const save = async () => {
    if (text.trim().length < 3) return;
    setSaving(true);
    try {
      await api(`/api/contacts/${contactId}/notes`, { json: { kind: isCorrection ? "FEEDBACK" : "NOTE", text } });
      setText("");
      setIsCorrection(false);
      toast("Saved. Updating the profile.");
      mutate();
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="rounded-xl border border-border bg-surface p-4">
        <label htmlFor="new-note" className="text-[14px] font-medium text-text">
          Add a note about {firstName}
        </label>
        <textarea
          id="new-note"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          }}
          placeholder="Anything the team should know before the next call"
          className={clsx(fieldClass, "mt-2 resize-none")}
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted">
            <input
              type="checkbox"
              checked={isCorrection}
              onChange={(e) => setIsCorrection(e.target.checked)}
              className="size-4 accent-[var(--accent)]"
            />
            This corrects something in the profile
          </label>
          <Button variant="primary" onClick={save} loading={saving} disabled={text.trim().length < 3}>
            Save note
          </Button>
        </div>
      </div>
      <p className="mt-2 px-1 text-[13px] text-subtle">
        Notes are private to you, but the profile everyone sees is updated from them.
      </p>

      <div className="mt-6">
        {!data ? (
          <Loading />
        ) : data.notes.filter((n) => n.text !== null).length === 0 ? (
          <p className="text-[14px] text-subtle">You haven&apos;t written any notes about {firstName} yet.</p>
        ) : (
          <ul className="space-y-3">
            {data.notes.filter((n) => n.text !== null).map((n) => (
              <NoteItem
                key={n.id}
                note={n}
                onChanged={() => {
                  mutate();
                  onChanged();
                }}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function NoteItem({ note, onChanged }: { note: NoteRow; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text ?? "");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toast = useToast();

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      setEditing(false);
      setConfirmDelete(false);
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="rounded-xl border border-border bg-surface px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] text-subtle">
          <span className="font-medium text-text">{note.mine ? "You" : note.author}</span>
          {note.kind === "FEEDBACK" && " · Correction"}
          {" · "}
          {formatDate(note.at)}
          {note.edited && " · Edited"}
        </p>
        {note.mine && !editing && (
          <div className="-mr-1.5 flex gap-0.5">
            <IconButton label="Edit note" onClick={() => setEditing(true)}>
              <PencilLine className="size-4" />
            </IconButton>
            <IconButton label="Delete note" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-4" />
            </IconButton>
          </div>
        )}
      </div>
      {note.text === null ? (
        <p className="mt-1 flex items-center gap-1.5 text-[14px] text-subtle">
          <Lock className="size-3.5" />
          Private note
        </p>
      ) : editing ? (
        <div className="mt-2">
          <textarea
            rows={3}
            value={text}
            autoFocus
            aria-label="Edit note"
            onChange={(e) => setText(e.target.value)}
            className={clsx(fieldClass, "resize-none")}
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(false);
                setText(note.text ?? "");
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={text.trim().length < 3 || text.trim() === note.text}
              onClick={() => run(() => api(`/api/notes/${note.id}`, { method: "PATCH", json: { text } }), "Note updated.")}
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap text-[14px] leading-relaxed text-text">{note.text}</p>
      )}
      {confirmDelete && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft px-3 py-2">
          <span className="text-[13px] text-text">Delete this note? Anything only it supports will leave the profile.</span>
          <div className="flex shrink-0 gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busy}
              onClick={() => run(() => api(`/api/notes/${note.id}`, { method: "DELETE" }), "Note deleted.")}
            >
              Delete
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function Loading() {
  return (
    <div className="flex items-center gap-2 text-[14px] text-muted">
      <Spinner className="size-4" />
      Loading
    </div>
  );
}

/** "2026-12-08 to 2026-12-10 10:00 AM PT" → "Tue, Dec 8 – Thu, Dec 10, 2026 · 10:00 AM PT" */
function formatWhen(when: string) {
  const m = /^(\d{4}-\d{2}-\d{2})(?: to (\d{4}-\d{2}-\d{2}))?\s*(.*)$/.exec(when);
  if (!m) return when;
  const fmt = (d: string, year: boolean) => {
    const [y, mo, da] = d.split("-").map(Number);
    return new Date(y, mo - 1, da).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(year ? { year: "numeric" } : {}),
    });
  };
  const range = m[2] ? `${fmt(m[1], false)} – ${fmt(m[2], true)}` : fmt(m[1], true);
  return m[3] ? `${range} · ${m[3]}` : range;
}