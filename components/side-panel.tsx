"use client";

import clsx from "clsx";
import { useState } from "react";
import useSWR from "swr";
import {
  ArrowLeft,
  Ban,
  CircleAlert,
  Lock,
  Mail,
  Mic,
  Minus,
  PencilLine,
  Plus,
  RefreshCw,
  StickyNote,
  Trash2,
} from "lucide-react";
import { api, fetcher, fmtTokens, formatDate, formatDateTime, timeAgo, useViewer } from "@/lib/client";
import { SECTION_META } from "@/lib/types";
import { Button, IconButton, Spinner, Tabs, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { ActivityData, ChangeRow, NoteRow, SourceDetail, VersionRow } from "./types";

export type PanelTab = "activity" | "notes" | "source";

export function SidePanel({
  contactId,
  tab,
  setTab,
  sourceRef,
  onCloseSource,
  working,
  onChanged,
}: {
  contactId: string;
  tab: PanelTab;
  setTab: (t: PanelTab) => void;
  sourceRef: string | null;
  onCloseSource: () => void;
  working: boolean;
  onChanged: () => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center border-b border-border px-3">
        {tab === "source" ? (
          <button
            onClick={onCloseSource}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-text"
          >
            <ArrowLeft className="size-3.5" />
            Source
          </button>
        ) : (
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: "activity", label: "Activity" },
              { value: "notes", label: "Notes" },
            ]}
          />
        )}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {tab === "activity" && <ActivityTab contactId={contactId} working={working} onChanged={onChanged} />}
        {tab === "notes" && <NotesTab contactId={contactId} working={working} onChanged={onChanged} />}
        {tab === "source" && sourceRef && <SourceTab sourceRef={sourceRef} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

const KIND_ICON: Record<string, typeof Mail> = {
  email_added: Mail,
  transcript_added: Mic,
  note_added: StickyNote,
  note_updated: PencilLine,
  note_deleted: Trash2,
  rebuild: RefreshCw,
};

type Item = { at: string; kind: "version"; v: VersionRow } | { at: string; kind: "change"; c: ChangeRow };

function ActivityTab({ contactId, working, onChanged }: { contactId: string; working: boolean; onChanged: () => void }) {
  const { data, error } = useSWR<ActivityData>(`/api/contacts/${contactId}/activity`, fetcher, {
    refreshInterval: working ? 1500 : 10000,
  });
  if (error) return <p className="p-4 text-[13px] text-danger">{error.message}</p>;
  if (!data) return <PanelLoading />;

  const inVersion = new Set(data.versions.flatMap((v) => (v.trigger ?? []).map((t) => t.id)));
  const items: Item[] = [
    ...data.versions.map((v) => ({ at: v.created_at, kind: "version" as const, v })),
    ...data.changes
      .filter((c) => !inVersion.has(c.id) && !(c.status === "done" && c.kind === "rebuild"))
      .map((c) => ({ at: c.processed_at ?? c.created_at, kind: "change" as const, c })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  return (
    <div className="p-4">
      {data.totals.calls > 0 && (
        <p className="mb-4 text-[12px] text-subtle">
          {data.totals.calls} model {data.totals.calls === 1 ? "call" : "calls"} ·{" "}
          {fmtTokens(data.totals.tokens_in + data.totals.tokens_out)} tokens total
        </p>
      )}
      {items.length === 0 ? (
        <p className="text-[13px] text-subtle">No activity yet.</p>
      ) : (
        <ol className="space-y-3">
          {items.map((it) =>
            it.kind === "version" ? (
              <VersionItem key={`v${it.v.id}`} v={it.v} />
            ) : (
              <ChangeItem key={`c${it.c.id}`} c={it.c} contactId={contactId} onChanged={onChanged} />
            ),
          )}
        </ol>
      )}
    </div>
  );
}

function ChangeItem({ c, contactId, onChanged }: { c: ChangeRow; contactId: string; onChanged: () => void }) {
  const Icon = KIND_ICON[c.kind] ?? RefreshCw;
  const toast = useToast();
  const status =
    c.status === "pending"
      ? { text: "Queued", cls: "text-muted" }
      : c.status === "processing"
        ? { text: "Processing", cls: "text-muted" }
        : c.status === "skipped"
          ? { text: c.detail ?? "Filtered", cls: "text-subtle" }
          : c.status === "failed"
            ? { text: c.detail ?? "Failed", cls: "text-danger" }
            : { text: c.detail ?? "Reviewed", cls: "text-subtle" };
  return (
    <li className="flex gap-3 rounded-lg px-1 py-1">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted">
        {c.status === "processing" ? (
          <Spinner className="size-3" />
        ) : c.status === "skipped" ? (
          <Ban className="size-3" />
        ) : c.status === "failed" ? (
          <CircleAlert className="size-3 text-danger" />
        ) : (
          <Icon className="size-3" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] text-text">{c.label}</p>
        <p className={clsx("mt-0.5 break-words text-[12px]", status.cls)}>{status.text}</p>
        <p className="mt-0.5 text-[12px] text-subtle">{timeAgo(c.processed_at ?? c.created_at)}</p>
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

function VersionItem({ v }: { v: VersionRow }) {
  const [open, setOpen] = useState(v.mode !== "build");
  const d = v.diff;
  const count = d ? d.added.length + d.updated.length + d.removed.length : 0;
  const title =
    v.mode === "build"
      ? `Profile built · Version ${v.version}`
      : v.mode === "noop"
        ? "Reviewed new activity"
        : `Profile updated · Version ${v.version}`;
  return (
    <li className="rounded-lg border border-border bg-surface p-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <RefreshCw className="size-3" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-text">{title}</p>
          <p className="mt-0.5 text-[13px] text-muted">{v.summary}</p>
          {v.trigger && v.trigger.length > 0 && v.mode !== "build" && (
            <ul className="mt-2 space-y-1">
              {v.trigger.map((t) => {
                const Icon = KIND_ICON[t.kind] ?? RefreshCw;
                return (
                  <li key={t.id} className="flex items-center gap-1.5 text-[12px] text-subtle">
                    <Icon className="size-3 shrink-0" />
                    <span className="truncate">{t.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {d && count > 0 && (
            <div className="mt-2">
              <button className="text-[12px] font-medium text-accent hover:underline" onClick={() => setOpen((o) => !o)}>
                {open ? "Hide changes" : `Show ${count} ${count === 1 ? "change" : "changes"}`}
              </button>
              {open && (
                <ul className="mt-2 space-y-2 border-l border-border pl-3">
                  {d.added.map((a, i) => (
                    <DiffLine key={`a${i}`} icon={<Plus className="size-3 text-success" />} section={a.section}>
                      {a.text}
                    </DiffLine>
                  ))}
                  {d.updated.map((u, i) => (
                    <DiffLine key={`u${i}`} icon={<PencilLine className="size-3 text-accent" />} section={u.section}>
                      <span className="text-subtle line-through decoration-border-strong">{u.before}</span>
                      <span className="mt-0.5 block">{u.after}</span>
                    </DiffLine>
                  ))}
                  {d.removed.map((r, i) => (
                    <DiffLine key={`r${i}`} icon={<Minus className="size-3 text-danger" />} section={r.section}>
                      <span className="text-subtle line-through decoration-border-strong">{r.text}</span>
                      {r.reason && <span className="mt-0.5 block text-[12px] text-muted">{r.reason}</span>}
                    </DiffLine>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="mt-2 text-[12px] text-subtle" title={formatDateTime(v.created_at)}>
            {timeAgo(v.created_at)}
            {v.model ? ` · ${fmtTokens(v.tokens_in + v.tokens_out)} tokens` : " · No model call"}
            {v.duration_ms ? ` · ${(v.duration_ms / 1000).toFixed(1)}s` : ""}
          </p>
        </div>
      </div>
    </li>
  );
}

function DiffLine({
  icon,
  section,
  children,
}: {
  icon: React.ReactNode;
  section: keyof typeof SECTION_META;
  children: React.ReactNode;
}) {
  return (
    <li className="text-[13px] text-text">
      <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle">
        {icon}
        {SECTION_META[section]?.title ?? section}
      </span>
      <span className="mt-0.5 block">{children}</span>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Notes                                                               */
/* ------------------------------------------------------------------ */

function NotesTab({ contactId, working, onChanged }: { contactId: string; working: boolean; onChanged: () => void }) {
  const { viewerId } = useViewer();
  const { data, mutate } = useSWR<{ notes: NoteRow[] }>(`/api/contacts/${contactId}/notes?viewer=${viewerId}`, fetcher, {
    refreshInterval: working ? 3000 : 15000,
  });
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"NOTE" | "FEEDBACK">("NOTE");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const save = async () => {
    if (text.trim().length < 3) return;
    setSaving(true);
    try {
      await api(`/api/contacts/${contactId}/notes`, { json: { kind, text } });
      setText("");
      toast(kind === "FEEDBACK" ? "Correction saved. The profile is updating." : "Note saved. The profile is updating.");
      mutate();
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4">
      <div className="rounded-lg border border-border bg-surface p-3">
        <Tabs
          value={kind}
          onChange={setKind}
          items={[
            { value: "NOTE", label: "Note" },
            { value: "FEEDBACK", label: "Correction" },
          ]}
        />
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          }}
          aria-label={kind === "NOTE" ? "New note" : "New correction"}
          placeholder={
            kind === "NOTE" ? "What should the team know before the next call?" : "What in the profile is wrong or outdated?"
          }
          className={clsx(fieldClass, "mt-2 resize-none")}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[12px] text-subtle">Only you can read your notes.</span>
          <Button size="sm" variant="primary" onClick={save} loading={saving} disabled={text.trim().length < 3}>
            Save
          </Button>
        </div>
      </div>

      <div className="mt-5">
        {!data ? (
          <PanelLoading />
        ) : data.notes.length === 0 ? (
          <p className="text-[13px] text-subtle">No notes yet.</p>
        ) : (
          <ul className="space-y-3">
            {data.notes.map((n) => (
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
    <li className="rounded-lg border border-border bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-subtle">
          <span className="font-medium text-muted">{note.mine ? "You" : note.author}</span>
          {" · "}
          {note.kind === "FEEDBACK" ? "Correction" : "Note"}
          {" · "}
          {formatDate(note.at)}
          {note.edited && " · Edited"}
        </p>
        {note.mine && !editing && (
          <div className="flex gap-0.5">
            <IconButton label="Edit note" onClick={() => setEditing(true)}>
              <PencilLine className="size-3.5" />
            </IconButton>
            <IconButton label="Delete note" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>
      {note.text === null ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-subtle">
          <Lock className="size-3.5" />
          Private to {note.author}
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
        <p className="mt-1.5 whitespace-pre-wrap text-[13px] text-text">{note.text}</p>
      )}
      {confirmDelete && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-md bg-danger-soft px-3 py-2">
          <span className="text-[12px] text-text">Delete this note? Claims that rely only on it will be removed.</span>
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

/* ------------------------------------------------------------------ */
/* Source viewer                                                       */
/* ------------------------------------------------------------------ */

function SourceTab({ sourceRef }: { sourceRef: string }) {
  const { viewerId } = useViewer();
  const { data, error } = useSWR<SourceDetail>(
    `/api/sources?ref=${encodeURIComponent(sourceRef)}&viewer=${viewerId}`,
    fetcher,
  );
  if (error) return <p className="p-4 text-[13px] text-danger">{error.message}</p>;
  if (!data) return <PanelLoading />;
  const Icon = data.type === "email" ? Mail : data.type === "transcript" ? Mic : StickyNote;
  const typeLabel = data.type === "email" ? "Email" : data.type === "transcript" ? "Meeting transcript" : "Teammate note";

  return (
    <article className="p-4">
      <p className="flex items-center gap-1.5 text-[12px] font-medium text-subtle">
        <Icon className="size-3.5" />
        {typeLabel}
        {data.date && <span className="font-normal">· {formatDateTime(data.date)}</span>}
      </p>
      <h3 className="mt-1.5 text-[15px] font-semibold leading-snug text-text">{data.title}</h3>

      {data.meta.length > 0 && (
        <dl className="mt-3 space-y-1 text-[12px]">
          {data.meta.map((m) => (
            <div key={m.label} className="flex gap-2">
              <dt className="w-16 shrink-0 text-subtle">{m.label}</dt>
              <dd className="min-w-0 break-words text-muted">{m.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {data.deleted && (
        <p className="mt-3 rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn">This note has since been deleted.</p>
      )}

      {!data.accessible ? (
        <div className="mt-4 rounded-lg border border-border bg-surface-2/60 p-4">
          <p className="flex items-center gap-1.5 text-[13px] font-medium text-text">
            <Lock className="size-3.5" />
            You don&apos;t have access to this {data.type === "note" ? "note" : data.type === "email" ? "email" : "recording"}
          </p>
          <p className="mt-1 text-[13px] text-muted">
            {data.type === "email"
              ? `It is in ${listNames(data.owners)}'s mailbox. You can see that it supports this profile, not its contents.`
              : data.type === "note"
                ? `Notes are private to their author, ${data.owners[0]}.`
                : `Only attendees can open this transcript: ${listNames(data.owners)}.`}
          </p>
        </div>
      ) : data.context ? (
        <div className="mt-4 space-y-2">
          {data.context.map((l) => (
            <div
              key={l.ordinal}
              className={clsx(
                "rounded-md px-3 py-2 text-[13px]",
                l.focus ? "bg-accent-soft text-text" : "text-muted",
              )}
            >
              <span className="font-medium text-text">{l.speaker}</span>
              <p className="mt-0.5">{l.text}</p>
            </div>
          ))}
          {data.speakerNote && <p className="pt-1 text-[12px] text-subtle">{data.speakerNote}</p>}
        </div>
      ) : (
        <div className="mt-4 whitespace-pre-wrap rounded-lg border border-border bg-surface p-3 text-[13px] leading-relaxed text-text">
          {data.body}
        </div>
      )}
      {data.accessible && data.type === "email" && data.owners.length > 1 && (
        <p className="mt-3 text-[12px] text-subtle">
          One message, found in {data.owners.length} mailboxes ({listNames(data.owners)}).
        </p>
      )}
    </article>
  );
}

function listNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? "another teammate";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function PanelLoading() {
  return (
    <div className="flex items-center gap-2 p-4 text-[13px] text-muted">
      <Spinner className="size-3.5" />
      Loading
    </div>
  );
}
