"use client";

import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import {
  CircleAlert,
  Mail,
  Mic,
  MoreHorizontal,
  NotebookPen,
  PencilLine,
  Phone,
  Plus,
  RefreshCw,
  StickyNote,
} from "lucide-react";
import { SECTION_META } from "@/lib/types";
import { api, formatDate, formatDateTime, timeAgo } from "@/lib/client";
import { Button, IconButton, Spinner, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { Claim, ContactState, RefInfo, SectionKey } from "./types";

const LEFT: SectionKey[] = ["role", "goals", "concerns", "changes"];
const RIGHT: SectionKey[] = ["communication", "relationships", "personal", "openQuestions"];

export function ProfileView({
  state,
  selectedRef,
  onSelectRef,
  onLogActivity,
  onShowActivity,
  onChanged,
}: {
  state: ContactState;
  selectedRef: string | null;
  onSelectRef: (ref: string) => void;
  onLogActivity: () => void;
  onShowActivity: () => void;
  onChanged: () => void;
}) {
  const { contact, profile, status, version } = state;
  const firstName = contact.name.split(" ")[0];
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [pendingClaims, setPendingClaims] = useState<Record<string, number>>({});

  // Clear "correction submitted" markers once a newer version lands.
  useEffect(() => {
    setPendingClaims((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v >= version)));
  }, [version]);

  const latestIsUpdate = state.lastChange && state.lastChange.mode !== "build" && version > 1;

  return (
    <div className="mx-auto w-full max-w-[1040px] px-6 pb-16 pt-7 lg:px-10">
      <Header state={state} onLogActivity={onLogActivity} onChanged={onChanged} />

      {latestIsUpdate && state.lastChange && (
        <button
          onClick={onShowActivity}
          className="mt-5 flex w-full items-start gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-left transition-colors hover:bg-surface-2"
        >
          <RefreshCw className="mt-0.5 size-4 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] text-text">{state.lastChange.summary}</div>
            <div className="mt-0.5 text-[12px] text-subtle">
              Latest update · {timeAgo(state.lastChange.created_at)} · View changes
            </div>
          </div>
        </button>
      )}

      {!profile ? (
        <EmptyProfile state={state} onChanged={onChanged} />
      ) : (
        <>
          <section className="mt-6 rounded-lg border border-border bg-surface px-5 py-4">
            <h2 className="text-[12px] font-medium uppercase tracking-wide text-subtle">Summary</h2>
            <p
              key={profile.summary.updatedIn}
              className={clsx(
                "mt-2 text-[15px] leading-relaxed text-text",
                profile.summary.updatedIn === version && latestIsUpdate && "flash rounded",
              )}
            >
              {profile.summary.text}
            </p>
            <Citations refs={profile.summary.sources} info={state.refs} selected={selectedRef} onSelect={onSelectRef} />
          </section>

          <div className="mt-6 grid gap-x-8 gap-y-6 lg:grid-cols-2">
            {[LEFT, RIGHT].map((col, i) => (
              <div key={i} className="flex min-w-0 flex-col gap-6">
                {col.map((key) => (
                  <Section
                    key={key}
                    section={key}
                    claims={profile.sections[key]}
                    firstName={firstName}
                    version={version}
                    highlight={Boolean(latestIsUpdate)}
                    refs={state.refs}
                    selectedRef={selectedRef}
                    onSelectRef={onSelectRef}
                    correcting={correcting}
                    setCorrecting={setCorrecting}
                    pendingClaims={pendingClaims}
                    onCorrected={(id) => {
                      setPendingClaims((p) => ({ ...p, [id]: version + 1 }));
                      onChanged();
                    }}
                    contactId={contact.id}
                  />
                ))}
              </div>
            ))}
          </div>
          {status.failed === 0 && !status.lastError && (
            <p className="mt-10 text-[12px] text-subtle">
              Built from emails, meeting transcripts and teammate notes. Select a source to see where a statement came from.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Header({
  state,
  onLogActivity,
  onChanged,
}: {
  state: ContactState;
  onLogActivity: () => void;
  onChanged: () => void;
}) {
  const { contact, status, version, updatedAt, profile } = state;
  const toast = useToast();
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  const act = async (action: "rebuild" | "retry") => {
    setBusy(true);
    setMenu(false);
    try {
      await api(`/api/contacts/${contact.id}/actions`, { json: { action } });
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const failed = !status.working && (status.lastError || status.failed > 0);

  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-tight text-text">{contact.name}</h1>
        <p className="mt-0.5 text-[14px] text-muted">
          {contact.title} · {contact.company}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
          <a href={`mailto:${contact.email}`} className="inline-flex items-center gap-1.5 hover:text-text">
            <Mail className="size-3.5" />
            {contact.email}
          </a>
          <a href={`tel:${contact.phone}`} className="inline-flex items-center gap-1.5 hover:text-text">
            <Phone className="size-3.5" />
            {contact.phone}
          </a>
        </div>
      </div>
      <div className="flex flex-col items-end gap-2">
        <div className="flex items-center gap-2">
          <Button onClick={onLogActivity}>
            <Plus className="size-3.5" />
            Log activity
          </Button>
          <div className="relative" ref={menuRef}>
            <IconButton label="More actions" onClick={() => setMenu((m) => !m)} className="size-8 border border-border bg-surface">
              <MoreHorizontal className="size-4" />
            </IconButton>
            {menu && (
              <div className="absolute right-0 top-9 z-20 w-56 rounded-lg border border-border bg-surface p-1 shadow-lg">
                <button
                  className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-text hover:bg-surface-2"
                  onClick={() => act("rebuild")}
                  disabled={busy || status.working}
                >
                  <RefreshCw className="mt-0.5 size-3.5 text-muted" />
                  <span>
                    Rebuild from all sources
                    <span className="block text-[12px] text-subtle">Re-reads the full history</span>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 text-[12px]">
          {status.working ? (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <Spinner className="size-3.5" />
              {profile ? "Updating profile" : "Building profile"}
            </span>
          ) : failed ? (
            <span className="inline-flex items-center gap-1.5 text-danger" title={status.lastError ?? undefined}>
              <CircleAlert className="size-3.5" />
              {profile ? "Last update failed" : "Build failed"}
              <button className="font-medium underline underline-offset-2" onClick={() => act("retry")} disabled={busy}>
                Retry
              </button>
            </span>
          ) : status.pending > 0 ? (
            <span className="text-muted">Update queued</span>
          ) : profile ? (
            <span className="text-subtle" title={updatedAt ? formatDateTime(updatedAt) : undefined}>
              Updated {timeAgo(updatedAt)} · Version {version}
            </span>
          ) : null}
        </div>
      </div>
    </header>
  );
}

function EmptyProfile({ state, onChanged }: { state: ContactState; onChanged: () => void }) {
  const { status, contact } = state;
  const toast = useToast();
  if (!status.llmConfigured) {
    return (
      <div className="mt-8 rounded-lg border border-border bg-surface px-6 py-8">
        <h2 className="text-[15px] font-semibold">Connect a model to build profiles</h2>
        <p className="mt-1 max-w-xl text-[13px] text-muted">
          Add an <code className="font-mono text-[12px] text-text">OPENROUTER_API_KEY</code> to the environment and reload. Free
          keys are available at openrouter.ai.
        </p>
      </div>
    );
  }
  if (!status.working && (status.lastError || status.failed > 0)) {
    return (
      <div className="mt-8 rounded-lg border border-border bg-surface px-6 py-8">
        <h2 className="text-[15px] font-semibold">The profile could not be built</h2>
        <p className="mt-1 max-w-xl break-words text-[13px] text-muted">{status.lastError}</p>
        <Button
          className="mt-4"
          variant="primary"
          onClick={async () => {
            try {
              await api(`/api/contacts/${contact.id}/actions`, { json: { action: "retry" } });
              onChanged();
            } catch (e) {
              toast((e as Error).message, "error");
            }
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-6" aria-busy>
      <div className="rounded-lg border border-border bg-surface px-5 py-4">
        <p className="text-[13px] text-muted">
          Reading {contact.name.split(" ")[0]}&apos;s emails, meeting transcripts and teammate notes. This usually takes under a
          minute.
        </p>
        <div className="mt-4 space-y-2">
          <div className="h-3 w-11/12 animate-pulse rounded bg-surface-2" />
          <div className="h-3 w-9/12 animate-pulse rounded bg-surface-2" />
        </div>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-2.5">
            <div className="h-3 w-32 animate-pulse rounded bg-surface-2" />
            <div className="h-3 w-full animate-pulse rounded bg-surface-2" />
            <div className="h-3 w-10/12 animate-pulse rounded bg-surface-2" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Section(props: {
  section: SectionKey;
  claims: Claim[];
  firstName: string;
  version: number;
  highlight: boolean;
  refs: Record<string, RefInfo>;
  selectedRef: string | null;
  onSelectRef: (ref: string) => void;
  correcting: string | null;
  setCorrecting: (id: string | null) => void;
  pendingClaims: Record<string, number>;
  onCorrected: (id: string) => void;
  contactId: string;
}) {
  const { section, claims } = props;
  const meta = SECTION_META[section];
  return (
    <section aria-labelledby={`h-${section}`}>
      <h2 id={`h-${section}`} className="flex items-baseline gap-2 border-b border-border pb-2 text-[13px] font-semibold text-text">
        {meta.title}
        {claims.length > 0 && <span className="text-[12px] font-normal text-subtle">{claims.length}</span>}
      </h2>
      {claims.length === 0 ? (
        <p className="pt-3 text-[13px] text-subtle">{meta.empty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {claims.map((c) => (
            <ClaimItem key={c.id} claim={c} {...props} />
          ))}
        </ul>
      )}
    </section>
  );
}

function basisLabel(basis: Claim["basis"], firstName: string) {
  switch (basis) {
    case "contact":
      return `Said by ${firstName}`;
    case "colleague":
      return "From their team";
    case "teammate":
      return "From our team";
    case "correction":
      return "Team correction";
  }
}

function ClaimItem({
  claim,
  firstName,
  version,
  highlight,
  refs,
  selectedRef,
  onSelectRef,
  correcting,
  setCorrecting,
  pendingClaims,
  onCorrected,
  contactId,
}: Parameters<typeof Section>[0] & { claim: Claim }) {
  const isNew = highlight && claim.updatedIn === version;
  const open = correcting === claim.id;
  const pending = pendingClaims[claim.id] !== undefined;
  return (
    <li className={clsx("group relative py-3", isNew && "flash -mx-2 rounded-md px-2")}>
      {isNew && <span className="absolute -left-3 top-4 size-1.5 rounded-full bg-accent" title="Changed in the latest update" />}
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-[14px] leading-relaxed text-text">
          {claim.person && <span className="font-medium">{claim.person} · </span>}
          {claim.text}
        </p>
        <IconButton
          label="Suggest a correction"
          onClick={() => setCorrecting(open ? null : claim.id)}
          className={clsx(
            "-mr-1 md:opacity-0 md:focus:opacity-100 md:group-hover:opacity-100",
            open && "md:opacity-100",
          )}
        >
          <PencilLine className="size-3.5" />
        </IconButton>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-subtle">
        <span>{basisLabel(claim.basis, firstName)}</span>
        {claim.confidence === "low" && <span className="text-warn">Unconfirmed</span>}
        {claim.asOf && <span>As of {formatDate(claim.asOf)}</span>}
        <Citations refs={claim.sources} info={refs} selected={selectedRef} onSelect={onSelectRef} inline />
      </div>
      {pending && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-[12px] text-muted">
          <Spinner className="size-3" /> Applying your correction
        </p>
      )}
      {open && (
        <CorrectionForm
          contactId={contactId}
          claimId={claim.id}
          onDone={() => {
            setCorrecting(null);
            onCorrected(claim.id);
          }}
          onCancel={() => setCorrecting(null)}
        />
      )}
    </li>
  );
}

function CorrectionForm({
  contactId,
  claimId,
  onDone,
  onCancel,
}: {
  contactId: string;
  claimId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const submit = async () => {
    if (text.trim().length < 3) return;
    setSaving(true);
    try {
      await api(`/api/contacts/${contactId}/notes`, { json: { kind: "FEEDBACK", text, targetClaimId: claimId } });
      toast("Correction saved. The profile is updating.");
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-3 rounded-md border border-border bg-surface-2/50 p-3">
      <label htmlFor={`fix-${claimId}`} className="text-[12px] font-medium text-text">
        What&apos;s wrong or out of date?
      </label>
      <textarea
        id={`fix-${claimId}`}
        autoFocus
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          if (e.key === "Escape") onCancel();
        }}
        placeholder="e.g. He moved to Azure in June, GCP is no longer relevant."
        className={clsx(fieldClass, "mt-1.5 resize-none bg-surface")}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[12px] text-subtle">Corrections outweigh emails and transcripts.</span>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" onClick={submit} loading={saving} disabled={text.trim().length < 3}>
            Submit correction
          </Button>
        </div>
      </div>
    </div>
  );
}

const ICONS = { email: Mail, transcript: Mic, note: StickyNote } as const;

export function Citations({
  refs,
  info,
  selected,
  onSelect,
  inline,
}: {
  refs: string[];
  info: Record<string, RefInfo>;
  selected: string | null;
  onSelect: (ref: string) => void;
  inline?: boolean;
}) {
  if (!refs.length) return null;
  return (
    <span className={clsx("inline-flex flex-wrap gap-1", !inline && "mt-3")}>
      {refs.map((r) => {
        const i = info[r];
        const Icon = i ? ICONS[i.type] : NotebookPen;
        return (
          <button
            key={r}
            onClick={() => onSelect(r)}
            title={i ? `${i.label}${i.date ? ` · ${formatDate(i.date, true)}` : ""}` : r}
            aria-label={`Open source: ${i?.label ?? r}`}
            className={clsx(
              "inline-flex h-5 items-center gap-1 rounded border px-1.5 text-[11px] font-medium transition-colors",
              selected === r
                ? "border-accent/60 bg-accent-soft text-accent"
                : "border-border bg-surface text-muted hover:border-border-strong hover:text-text",
            )}
          >
            <Icon className="size-3" />
            {i?.date ? formatDate(i.date) : "Source"}
          </button>
        );
      })}
    </span>
  );
}
