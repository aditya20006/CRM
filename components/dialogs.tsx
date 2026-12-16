"use client";

import clsx from "clsx";
import { useState } from "react";
import useSWR from "swr";
import { Check, Mail, Mic, PencilLine, StickyNote, Trash2 } from "lucide-react";
import { api, fetcher, formatDateTime } from "@/lib/client";
import { Button, Dialog, Label, Tabs, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { IncomingEvent } from "./types";

/* ------------------------------------------------------------------ */
/* Log an email or a meeting                                           */
/* ------------------------------------------------------------------ */

export function LogActivityDialog({
  open,
  onClose,
  contact,
  onLogged,
}: {
  open: boolean;
  onClose: () => void;
  contact: { id: string; name: string };
  onLogged: () => void;
}) {
  const [type, setType] = useState<"email" | "meeting">("email");
  const [direction, setDirection] = useState<"inbound" | "outbound">("inbound");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [transcript, setTranscript] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const first = contact.name.split(" ")[0];

  const valid = type === "email" ? subject.trim() && body.trim() : title.trim() && transcript.trim();

  const submit = async () => {
    setSaving(true);
    try {
      await api(`/api/contacts/${contact.id}/activity-log`, {
        json: type === "email" ? { type, direction, subject, body } : { type, title, transcript },
      });
      toast(type === "email" ? "Email logged. The profile is updating." : "Meeting logged. The profile is updating.");
      setSubject("");
      setBody("");
      setTitle("");
      setTranscript("");
      onLogged();
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Log activity"
      description={`Add an email or meeting with ${contact.name}.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={saving} disabled={!valid}>
            Log {type}
          </Button>
        </>
      }
    >
      <Tabs
        value={type}
        onChange={setType}
        items={[
          { value: "email", label: "Email" },
          { value: "meeting", label: "Meeting" },
        ]}
      />
      {type === "email" ? (
        <div className="mt-4 space-y-4">
          <div>
            <Label>Direction</Label>
            <div className="grid grid-cols-2 gap-2">
              {(["inbound", "outbound"] as const).map((d) => (
                <button
                  key={d}
                  onClick={() => setDirection(d)}
                  aria-pressed={direction === d}
                  className={clsx(
                    "h-8 rounded-md border text-[13px] font-medium transition-colors",
                    direction === d
                      ? "border-accent/60 bg-accent-soft text-accent"
                      : "border-border bg-surface text-muted hover:text-text",
                  )}
                >
                  {d === "inbound" ? `From ${first}` : `To ${first}`}
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label htmlFor="log-subject">Subject</Label>
            <input id="log-subject" className={fieldClass} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="log-body">Message</Label>
            <textarea
              id="log-body"
              rows={7}
              className={clsx(fieldClass, "resize-y")}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Paste the email. Quoted replies and signatures are stripped automatically."
            />
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="log-title">Meeting title</Label>
            <input id="log-title" className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="log-transcript">Transcript</Label>
            <textarea
              id="log-transcript"
              rows={8}
              className={clsx(fieldClass, "resize-y font-mono text-[12px]")}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder={`${first}: We need this live before the March board meeting.\nPriya Nair: Understood, we'll plan backwards from that.`}
            />
            <p className="mt-1.5 text-[12px] text-subtle">One line per utterance, formatted as Speaker: text.</p>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Incoming CRM activity                                               */
/* ------------------------------------------------------------------ */

const EVENT_ICON: Record<string, typeof Mail> = {
  EMAIL_ADDED: Mail,
  TRANSCRIPT_ADDED: Mic,
  INSIGHT_ADDED: StickyNote,
  INSIGHT_UPDATED: PencilLine,
  INSIGHT_DELETED: Trash2,
};

export function IncomingDialog({
  open,
  onClose,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  onApplied: (contactIds: string[]) => void;
}) {
  const { data, mutate } = useSWR<{ events: IncomingEvent[] }>(open ? "/api/live-events" : null, fetcher);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const remaining = data?.events.filter((e) => !e.appliedAt).length ?? 0;

  const apply = async (body: { eventId?: string; all?: boolean }) => {
    setBusy(body.eventId ?? "all");
    try {
      const res = await api<{ contacts: string[] }>("/api/live-events", { json: body });
      await mutate();
      onApplied(res.contacts);
      toast(body.all ? "All activity synced. Profiles are updating." : "Synced. The profile is updating.");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width="max-w-2xl"
      title="Incoming activity"
      description="New emails, meetings and note changes captured since the last sync."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" onClick={() => apply({ all: true })} loading={busy === "all"} disabled={!remaining || !!busy}>
            Sync all{remaining ? ` (${remaining})` : ""}
          </Button>
        </>
      }
    >
      {!data ? (
        <p className="text-[13px] text-muted">Loading</p>
      ) : (
        <ul className="divide-y divide-border">
          {data.events.map((e) => {
            const Icon = EVENT_ICON[e.type] ?? Mail;
            return (
              <li key={e.id} className="flex items-start gap-3 py-3">
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted">
                  <Icon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-text">{e.title}</p>
                  {e.detail && <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{e.detail}</p>}
                  <p className="mt-1 text-[12px] text-subtle">
                    {e.contactName ? `${e.contactName} · ` : ""}
                    {formatDateTime(e.occurredAt)}
                  </p>
                </div>
                {e.appliedAt ? (
                  <span className="inline-flex h-7 items-center gap-1 text-[12px] font-medium text-success">
                    <Check className="size-3.5" />
                    Synced
                  </span>
                ) : (
                  <Button size="sm" onClick={() => apply({ eventId: e.id })} loading={busy === e.id} disabled={!!busy}>
                    Sync
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Reset                                                               */
/* ------------------------------------------------------------------ */

export function ResetDialog({ open, onClose, onReset }: { open: boolean; onClose: () => void; onReset: () => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Reset workspace?"
      description="Restores the original emails, meetings and notes, and clears every generated profile. Profiles are rebuilt the next time you open them."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api("/api/reset", { json: {} });
                onReset();
                onClose();
                toast("Workspace reset.");
              } catch (e) {
                toast((e as Error).message, "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            Reset workspace
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-muted">This can&apos;t be undone.</p>
    </Dialog>
  );
}
