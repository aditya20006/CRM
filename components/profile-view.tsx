"use client";

import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { CircleAlert, Mail, MoreHorizontal, PencilLine, Phone, Plus, RefreshCw } from "lucide-react";
import { SECTION_META } from "@/lib/types";
import { api, formatDate, formatDateTime, timeAgo } from "@/lib/client";
import { Button, IconButton, Spinner, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { Claim, ContactState, SectionKey } from "./types";

/** Ordered by what matters most right before a call. */
const ORDER: SectionKey[] = [
  "goals",
  "concerns",
  "communication",
  "role",
  "relationships",
  "changes",
  "personal",
  "openQuestions",
];

export interface SourceRequest {
  title: string;
  refs: string[];
  /** Text to look for inside each source, so the matching passage can be highlighted. */
  query: string;
}

/* ------------------------------------------------------------------ */
/* Header                                                              */
/* ------------------------------------------------------------------ */

export function ProfileHeader({
  state,
  onLogActivity,
  onChanged,
}: {
  state: ContactState;
  onLogActivity: () => void;
  onChanged: () => void;
}) {
  const { contact, status, updatedAt, profile } = state;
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
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-text">{contact.name}</h1>
        <p className="mt-1 text-[15px] text-muted">
          {contact.title}, {contact.company}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-subtle">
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

      <div className="flex flex-col items-start gap-2 sm:items-end">
        <div className="flex items-center gap-2">
          <Button onClick={onLogActivity}>
            <Plus className="size-3.5" />
            Log activity
          </Button>
          <div className="relative" ref={menuRef}>
            <IconButton
              label="More actions"
              onClick={() => setMenu((m) => !m)}
              className="size-8 border border-border bg-surface"
            >
              <MoreHorizontal className="size-4" />
            </IconButton>
            {menu && (
              <div className="absolute right-0 top-10 z-20 w-60 rounded-lg border border-border bg-surface p-1 shadow-lg">
                <button
                  className="flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-[13px] text-text hover:bg-surface-2 disabled:opacity-50"
                  onClick={() => act("rebuild")}
                  disabled={busy || status.working}
                >
                  <RefreshCw className="mt-0.5 size-3.5 text-muted" />
                  <span>
                    Rebuild profile
                    <span className="block text-[12px] text-subtle">Re-read every email, meeting and note</span>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
        <p className="text-[13px]">
          {status.working ? (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <Spinner className="size-3.5" />
              {profile ? "Updating…" : "Building profile…"}
            </span>
          ) : failed ? (
            <span className="inline-flex items-center gap-1.5 text-danger" title={status.lastError ?? undefined}>
              <CircleAlert className="size-3.5" />
              {profile ? "Update failed" : "Build failed"}
              <button className="font-medium underline underline-offset-2" onClick={() => act("retry")} disabled={busy}>
                Retry
              </button>
            </span>
          ) : status.pending > 0 ? (
            <span className="text-muted">Update queued</span>
          ) : profile ? (
            <span className="text-subtle" title={updatedAt ? formatDateTime(updatedAt) : undefined}>
              Updated {timeAgo(updatedAt)}
            </span>
          ) : null}
        </p>
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Profile tab                                                         */
/* ------------------------------------------------------------------ */

export function ProfileBody({
  state,
  onOpenSources,
  onShowActivity,
  onChanged,
}: {
  state: ContactState;
  onOpenSources: (req: SourceRequest) => void;
  onShowActivity: () => void;
  onChanged: () => void;
}) {
  const { contact, profile, version } = state;
  const firstName = contact.name.split(" ")[0];
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [pendingClaims, setPendingClaims] = useState<Record<string, number>>({});

  useEffect(() => {
    setPendingClaims((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v >= version)));
  }, [version]);

  if (!profile) return <EmptyProfile state={state} onChanged={onChanged} />;

  const visible = (refs: string[]) => refs.filter((r) => state.refs[r]?.accessible);
  const recentUpdate = state.lastChange && state.lastChange.mode !== "build" && version > 1 ? state.lastChange : null;
  const isFresh = (c: { updatedIn: number }) => Boolean(recentUpdate) && c.updatedIn === version;

  return (
    <div className="space-y-5">
      {recentUpdate && (
        <div className="flex items-start gap-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3">
          <RefreshCw className="mt-0.5 size-4 shrink-0 text-accent" />
          <p className="min-w-0 flex-1 text-[14px] text-text">
            <span className="font-medium">Updated {timeAgo(recentUpdate.created_at)}.</span> {recentUpdate.summary}{" "}
            <button onClick={onShowActivity} className="font-medium text-accent underline-offset-2 hover:underline">
              See what changed
            </button>
          </p>
        </div>
      )}

      <section className="rounded-xl border border-border bg-surface px-6 py-5">
        <h2 className="text-[13px] font-semibold text-subtle">Summary</h2>
        <p
          key={profile.summary.updatedIn}
          className={clsx("mt-2 text-[16px] leading-relaxed text-text", isFresh(profile.summary) && "flash rounded")}
        >
          {profile.summary.text}
        </p>
        {visible(profile.summary.sources).length > 0 && (
          <button
            onClick={() => onOpenSources({ title: "Summary", refs: visible(profile.summary.sources), query: profile.summary.text })}
            className="mt-3 text-[13px] font-medium text-accent underline-offset-2 hover:underline"
          >
            Based on {visible(profile.summary.sources).length}{" "}
            {visible(profile.summary.sources).length === 1 ? "source" : "sources"}
          </button>
        )}
      </section>

      {ORDER.map((key) => (
        <Section
          key={key}
          section={key}
          claims={profile.sections[key]}
          firstName={firstName}
          isFresh={isFresh}
          visible={visible}
          onOpenSources={onOpenSources}
          correcting={correcting}
          setCorrecting={setCorrecting}
          pendingClaims={pendingClaims}
          onCorrected={(id) => {
            setPendingClaims((p) => ({ ...p, [id]: version }));
            onChanged();
          }}
          contactId={contact.id}
        />
      ))}
    </div>
  );
}

function EmptyProfile({ state, onChanged }: { state: ContactState; onChanged: () => void }) {
  const { status, contact } = state;
  const toast = useToast();
  if (!status.llmConfigured) {
    return (
      <div className="rounded-xl border border-border bg-surface px-6 py-8">
        <h2 className="text-[16px] font-semibold">Connect a model to build profiles</h2>
        <p className="mt-1 max-w-xl text-[14px] text-muted">
          Add a <code className="font-mono text-[13px] text-text">GEMINI_API_KEY</code> or <code className="font-mono text-[13px] text-text">OPENROUTER_API_KEY</code> to the environment and reload.
        </p>
      </div>
    );
  }
  if (!status.working && (status.lastError || status.failed > 0)) {
    return (
      <div className="rounded-xl border border-border bg-surface px-6 py-8">
        <h2 className="text-[16px] font-semibold">The profile couldn&apos;t be built</h2>
        <p className="mt-1 max-w-xl break-words text-[14px] text-muted">{status.lastError}</p>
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
    <div className="rounded-xl border border-border bg-surface px-6 py-6" aria-busy>
      <p className="flex items-center gap-2 text-[14px] text-muted">
        <Spinner className="size-4" />
        Reading {contact.name.split(" ")[0]}&apos;s emails, meetings and notes. This takes about a minute.
      </p>
      <div className="mt-5 space-y-2.5">
        <div className="h-3 w-11/12 animate-pulse rounded bg-surface-2" />
        <div className="h-3 w-9/12 animate-pulse rounded bg-surface-2" />
        <div className="h-3 w-10/12 animate-pulse rounded bg-surface-2" />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sections and claims                                                 */
/* ------------------------------------------------------------------ */

interface SectionProps {
  section: SectionKey;
  claims: Claim[];
  firstName: string;
  isFresh: (c: { updatedIn: number }) => boolean;
  visible: (refs: string[]) => string[];
  onOpenSources: (req: SourceRequest) => void;
  correcting: string | null;
  setCorrecting: (id: string | null) => void;
  pendingClaims: Record<string, number>;
  onCorrected: (id: string) => void;
  contactId: string;
}

const PREVIEW = 3;

/** Urgent first, then the most recent. */
function byPriority(a: Claim, b: Claim) {
  const u = (c: Claim) => (c.urgency === "high" ? 0 : 1);
  if (u(a) !== u(b)) return u(a) - u(b);
  return (b.asOf ?? "").localeCompare(a.asOf ?? "");
}

function Section(props: SectionProps) {
  const { section, isFresh, correcting } = props;
  const claims = [...props.claims].sort(byPriority);
  const meta = SECTION_META[section];
  const [expanded, setExpanded] = useState(false);
  if (claims.length === 0) return null;
  // Freshly updated claims and the one being corrected always stay visible.
  const shown = expanded
    ? claims
    : claims.filter((c, i) => i < PREVIEW || isFresh(c) || c.id === correcting);
  const hidden = claims.length - shown.length;
  return (
    <section aria-labelledby={`h-${section}`} className="rounded-xl border border-border bg-surface">
      <h2 id={`h-${section}`} className="px-5 pt-4 text-[15px] font-semibold text-text">
        {meta.title}
      </h2>
      <ul className="divide-y divide-border px-5 pt-0.5">
        {shown.map((c) => (
          <ClaimRow key={c.id} claim={c} {...props} />
        ))}
      </ul>
      {(hidden > 0 || expanded) && claims.length > PREVIEW ? (
        <button
          onClick={() => setExpanded((e) => !e)}
          className="w-full border-t border-border px-5 py-2.5 text-left text-[13px] font-medium text-accent hover:bg-surface-2/60"
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </button>
      ) : (
        <div className="pb-1.5" />
      )}
    </section>
  );
}

function attribution(basis: Claim["basis"], firstName: string) {
  switch (basis) {
    case "contact":
      return `${firstName} said`;
    case "colleague":
      return "Their team said";
    case "teammate":
      return "Our team noted";
    case "correction":
      return "Corrected by our team";
  }
}

function ClaimRow({
  claim,
  section,
  firstName,
  isFresh,
  visible,
  onOpenSources,
  correcting,
  setCorrecting,
  pendingClaims,
  onCorrected,
  contactId,
}: SectionProps & { claim: Claim }) {
  const fresh = isFresh(claim);
  const open = correcting === claim.id;
  const pending = pendingClaims[claim.id] !== undefined;
  const mine = visible(claim.sources);
  const n = mine.length;

  return (
    <li className={clsx("group py-3", fresh && "flash -mx-3 rounded-lg px-3")}>
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 text-[15px] leading-relaxed text-text">
          {claim.person && <span className="font-semibold">{claim.person}. </span>}
          {claim.text}
        </p>
        <IconButton
          label="Correct this"
          onClick={() => setCorrecting(open ? null : claim.id)}
          className={clsx(
            "-mr-1.5 md:opacity-0 md:focus:opacity-100 md:group-hover:opacity-100",
            open && "md:opacity-100",
          )}
        >
          <PencilLine className="size-4" />
        </IconButton>
      </div>

      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px] text-subtle">
        {fresh && <span className="font-medium text-accent">Updated ·</span>}
        {claim.urgency === "high" && <span className="font-medium text-danger">Urgent ·</span>}
        {claim.confidential && (
          <span className="font-medium text-warn" title="Shared in confidence. Only teammates who were in that conversation can see this.">
            Confidential ·
          </span>
        )}
        <span className={clsx(claim.basis === "correction" && "font-medium text-accent")}>
          {section === "openQuestions" && !claim.sources.length ? "Gap in the record" : attribution(claim.basis, firstName)}
        </span>
        {claim.asOf && <span>· {formatDate(claim.asOf)}</span>}
        {claim.confidence === "low" && <span className="font-medium text-warn">· Unconfirmed</span>}
        {n > 0 && (
          <>
            <span aria-hidden>·</span>
            <button
              onClick={() => onOpenSources({ title: claim.text, refs: mine, query: claim.text })}
              className="font-medium text-muted underline decoration-border-strong underline-offset-2 hover:text-text hover:decoration-current"
            >
              {n} {n === 1 ? "source" : "sources"}
            </button>
          </>
        )}
      </p>

      {pending && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-muted">
          <Spinner className="size-3.5" /> Applying your correction…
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
      toast("Correction saved. Updating the profile.");
      onDone();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-3 rounded-lg border border-border bg-bg p-3">
      <label htmlFor={`fix-${claimId}`} className="text-[13px] font-medium text-text">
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
        placeholder="e.g. They moved to Azure in June. GCP is no longer relevant."
        className={clsx(fieldClass, "mt-1.5 resize-none")}
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-subtle">Your correction outweighs emails and transcripts.</span>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" onClick={submit} loading={saving} disabled={text.trim().length < 3}>
            Save correction
          </Button>
        </div>
      </div>
    </div>
  );
}
