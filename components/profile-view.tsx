"use client";

import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import {
  Briefcase,
  CalendarClock,
  CircleAlert,
  CircleHelp,
  Clock,
  History,
  Layers,
  Lock,
  Mail,
  MessagesSquare,
  Mic,
  MoreHorizontal,
  PencilLine,
  Phone,
  Plus,
  RefreshCw,
  ShieldAlert,
  StickyNote,
  Target,
  TriangleAlert,
  UserRound,
  Users,
} from "lucide-react";
import { SECTION_KEYS } from "@/lib/types";
import { api, formatDate, formatDateTime, timeAgo } from "@/lib/client";
import { Button, IconButton, Spinner, fieldClass } from "./ui";
import { useToast } from "./toast";
import type { Claim, ContactState, SectionKey } from "./types";

export interface SourceRequest {
  title: string;
  refs: string[];
  /** Text to look for inside each source, so the matching passage can be highlighted. */
  query: string;
  /** Team view: lets the drawer describe sources the reader can't open (metadata only). */
  contactId?: string;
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
      <div className="flex min-w-0 items-start gap-4">
        <span
          className="hidden size-14 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-[18px] font-semibold tracking-tight text-accent sm:flex"
          aria-hidden
        >
          {initials(contact.name)}
        </span>
        <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-text">{contact.name}</h1>
        <p className="mt-0.5 text-[15px] text-muted">
          {contact.title} · {contact.company}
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

  if (state.empty || profile?.empty) return <NoSharedActivity name={firstName} />;
  if (!profile) return <EmptyProfile state={state} onChanged={onChanged} />;

  // Every cited source is one the viewer can open; this only drops refs that vanished.
  const visible = (refs: string[]) => refs.filter((r) => state.refs[r]);
  const recentUpdate = state.lastChange && state.lastChange.mode !== "build" && version > 1 ? state.lastChange : null;
  const isFresh = (c: { updatedIn: number }) => Boolean(recentUpdate) && c.updatedIn === version;

  const shared: Omit<SectionProps, "section" | "claims" | "variant"> = {
    firstName,
    refs: state.refs,
    isFresh,
    visible,
    onOpenSources,
    correcting,
    setCorrecting,
    pendingClaims,
    onCorrected: (id) => {
      setPendingClaims((p) => ({ ...p, [id]: version }));
      onChanged();
    },
    contactId: contact.id,
    readOnly: state.view === "team",
  };
  const section = (key: SectionKey, variant: Variant = "list") => (
    <Section key={key} section={key} claims={profile.sections[key]} variant={variant} {...shared} />
  );

  return (
    <div className="space-y-6">
      {recentUpdate && (
        <div className="flex items-start gap-3 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3">
          <RefreshCw className="mt-0.5 size-4 shrink-0 text-accent" />
          <p className="min-w-0 flex-1 text-[14px] leading-relaxed text-text">
            <span className="font-medium">Updated {timeAgo(recentUpdate.created_at)}.</span> {recentUpdate.summary}{" "}
            <button onClick={onShowActivity} className="font-medium text-accent underline-offset-2 hover:underline">
              See what changed
            </button>
          </p>
        </div>
      )}

      <Brief state={state} visible={visible} isFresh={isFresh} onOpenSources={onOpenSources} />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6">
          {section("goals")}
          {section("concerns")}
          {section("communication")}
          {section("changes", "timeline")}
        </div>
        <aside className="space-y-6">
          {section("role", "compact")}
          {section("relationships", "people")}
          {section("openQuestions", "questions")}
          {section("personal", "compact")}
        </aside>
      </div>
    </div>
  );
}

/** The viewer has no emails, meetings or notes with this contact: nothing to show, nothing generated. */
function NoSharedActivity({ name }: { name: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface px-6 py-8">
      <h2 className="text-[16px] font-semibold">No shared activity yet</h2>
      <p className="mt-1 max-w-xl text-[14px] text-muted">
        You haven&apos;t been on any emails or meetings with {name}, and you have no notes about them. The profile builds from
        your own activity once there is some. Log an email or a meeting, or add a note to start.
      </p>
    </div>
  );
}

function EmptyProfile({ state, onChanged }: { state: ContactState; onChanged: () => void }) {
  const { status, contact } = state;
  const toast = useToast();
  if (!status.llmConfigured) {
    return (
      <div className="rounded-2xl border border-border bg-surface px-6 py-8">
        <h2 className="text-[16px] font-semibold">Connect a model to build profiles</h2>
        <p className="mt-1 max-w-xl text-[14px] text-muted">
          Add a <code className="font-mono text-[13px] text-text">GEMINI_API_KEY</code> or <code className="font-mono text-[13px] text-text">OPENROUTER_API_KEY</code> to the environment and reload.
        </p>
      </div>
    );
  }
  if (!status.working && (status.lastError || status.failed > 0)) {
    return (
      <div className="rounded-2xl border border-border bg-surface px-6 py-8">
        <h2 className="text-[16px] font-semibold">The profile couldn&apos;t be built</h2>
        <p className="mt-1 max-w-xl break-words text-[14px] text-muted">{status.lastError}</p>
        <Button
          className="mt-4"
          variant="primary"
          onClick={async () => {
            try {
              await api(`/api/contacts/${contact.id}/actions`, { json: { action: "retry", view: state.view } });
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
    <div className="rounded-2xl border border-border bg-surface px-6 py-6" aria-busy>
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
/* Brief: what to know in ten seconds                                  */
/* ------------------------------------------------------------------ */

/** First sentence as the headline, the rest as supporting text. */
function splitSummary(text: string) {
  const m = text.match(/^(.+?[.!?])\s+(?=[A-Z0-9"(])/);
  return m ? { lead: m[1], rest: text.slice(m[0].length) } : { lead: text, rest: "" };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Brief({
  state,
  visible,
  isFresh,
  onOpenSources,
}: {
  state: ContactState;
  visible: (refs: string[]) => string[];
  isFresh: (c: { updatedIn: number }) => boolean;
  onOpenSources: (req: SourceRequest) => void;
}) {
  const profile = state.profile!;
  const { lead, rest } = splitSummary(profile.summary.text);
  const sources = visible(profile.summary.sources);
  const today = new Date().toISOString().slice(0, 10);
  const next = [...(profile.events ?? [])]
    .filter((e) => (e.end ?? e.start) >= today && e.kind !== "away")
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  const urgent = SECTION_KEYS.flatMap((k) => profile.sections[k].filter((c) => c.urgency === "high").map((c) => ({ c, k })));
  const { activity } = state;

  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="px-5 pb-5 pt-5 sm:px-6 sm:pt-6">
        <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-subtle">Before your call</p>
        <div key={profile.summary.updatedIn} className={clsx(isFresh(profile.summary) && "flash -mx-2 rounded-lg px-2")}>
          <p className="mt-2 max-w-[62ch] text-balance text-[17px] font-semibold sm:text-[19px] leading-snug tracking-tight text-text">{lead}</p>
          {rest && <p className="mt-2.5 max-w-[72ch] text-[14.5px] leading-relaxed text-muted">{rest}</p>}
        </div>
        {sources.length > 0 && (
          <button
            onClick={() => onOpenSources({ title: "Summary", refs: sources, query: profile.summary.text })}
            className="mt-3 text-[13px] font-medium text-accent underline-offset-2 hover:underline"
          >
            Based on {plural(sources.length, "source")}
          </button>
        )}
      </div>

      <dl className="grid grid-cols-2 border-t border-border sm:grid-cols-4 [&>div]:border-border [&>div:nth-child(odd)]:border-r sm:[&>div]:border-r sm:[&>div:last-child]:border-r-0 [&>div:nth-child(-n+2)]:border-b sm:[&>div:nth-child(-n+2)]:border-b-0">
        <Fact icon={Clock} label="Last contact" value={activity?.lastContact ? timeAgo(activity.lastContact) : "No contact yet"} title={activity?.lastContact ? formatDateTime(activity.lastContact) : undefined} />
        <Fact
          icon={CalendarClock}
          label="Coming up"
          value={next ? next.title : "Nothing scheduled"}
          sub={next ? formatDate(next.start) : undefined}
        />
        <Fact
          icon={Layers}
          label="Built from"
          value={activity ? plural(activity.emails, "email") : "—"}
          sub={activity ? `${plural(activity.meetings, "meeting")} · ${plural(activity.notes, "note")}` : undefined}
        />
        <Fact
          icon={TriangleAlert}
          label="Needs attention"
          value={urgent.length ? `${urgent.length} time-sensitive` : "Nothing urgent"}
          tone={urgent.length ? "danger" : undefined}
        />
      </dl>

      {urgent.length > 0 && (
        <ul className="space-y-1 border-t border-border bg-danger-soft/40 px-5 py-3 sm:px-6">
          {urgent.slice(0, 3).map(({ c, k }) => (
            <li key={c.id}>
              <a
                href={`#claim-${c.id}`}
                className="group flex items-baseline gap-2.5 rounded-md py-1 text-[13.5px] text-text"
              >
                <span className="mt-1.5 size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-danger" aria-hidden />
                <span className="min-w-0 flex-1 truncate group-hover:underline group-hover:underline-offset-2">
                  {c.label ? <span className="font-medium">{c.label}</span> : c.text}
                  {c.label && <span className="hidden text-muted sm:inline"> — {c.text}</span>}
                </span>
                <span className="hidden shrink-0 text-[12px] text-subtle sm:inline">{sectionTitle(k, "")}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Fact({
  icon: Icon,
  label,
  value,
  sub,
  title,
  tone,
}: {
  icon: typeof Clock;
  label: string;
  value: string;
  sub?: string;
  title?: string;
  tone?: "danger";
}) {
  return (
    <div className="min-w-0 px-5 py-3.5 sm:px-6" title={title}>
      <dt className="flex items-center gap-1.5 text-[12px] font-medium text-subtle">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </dt>
      <dd className={clsx("mt-1 truncate text-[14px] font-medium", tone === "danger" ? "text-danger" : "text-text")} title={value}>
        {value}
      </dd>
      {sub && <dd className="truncate text-[12.5px] text-subtle">{sub}</dd>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sections and claims                                                 */
/* ------------------------------------------------------------------ */

type Variant = "list" | "compact" | "people" | "timeline" | "questions";

const SECTION_UI: Record<SectionKey, { title: (first: string) => string; icon: typeof Clock }> = {
  goals: { title: () => "Priorities", icon: Target },
  concerns: { title: () => "Concerns and risks", icon: ShieldAlert },
  communication: { title: (f) => (f ? `How to work with ${f}` : "Working style"), icon: MessagesSquare },
  changes: { title: () => "What has changed", icon: History },
  role: { title: () => "Role and scope", icon: Briefcase },
  relationships: { title: (f) => (f ? `People around ${f}` : "Key people"), icon: Users },
  openQuestions: { title: () => "Worth asking", icon: CircleHelp },
  personal: { title: () => "Personal", icon: UserRound },
};
const sectionTitle = (k: SectionKey, first: string) => SECTION_UI[k].title(first);

interface SectionProps {
  section: SectionKey;
  claims: Claim[];
  variant: Variant;
  firstName: string;
  refs: ContactState["refs"];
  isFresh: (c: { updatedIn: number }) => boolean;
  visible: (refs: string[]) => string[];
  onOpenSources: (req: SourceRequest) => void;
  correcting: string | null;
  setCorrecting: (id: string | null) => void;
  pendingClaims: Record<string, number>;
  onCorrected: (id: string) => void;
  contactId: string;
  /** Team view: no corrections from here (a correction is a private note on your own profile). */
  readOnly?: boolean;
}

/** Urgent first, then the most recent. */
function byPriority(a: Claim, b: Claim) {
  const u = (c: Claim) => (c.urgency === "high" ? 0 : 1);
  if (u(a) !== u(b)) return u(a) - u(b);
  return (b.asOf ?? "").localeCompare(a.asOf ?? "");
}

function Section(props: SectionProps) {
  const { section, isFresh, correcting, variant, firstName } = props;
  const claims = [...props.claims].sort(
    variant === "timeline" ? (a, b) => (b.asOf ?? "").localeCompare(a.asOf ?? "") : byPriority,
  );
  const [expanded, setExpanded] = useState(false);
  const ui = SECTION_UI[section];
  const Icon = ui.icon;
  const small = variant !== "list" && variant !== "timeline";
  const preview = variant === "people" ? 4 : 3;

  // An empty personal section says so: a gap is information too. Other empty sections are left out.
  if (claims.length === 0 && section !== "personal") return null;
  const shown = expanded ? claims : claims.filter((c, i) => i < preview || isFresh(c) || c.id === correcting);
  const hidden = claims.length - shown.length;

  return (
    <section aria-labelledby={`h-${section}`} className="rounded-2xl border border-border bg-surface">
      <header className="flex items-center gap-2 px-5 pb-1 pt-4">
        <Icon className="size-4 text-subtle" aria-hidden />
        <h2 id={`h-${section}`} className={clsx("font-semibold text-text", small ? "text-[14px]" : "text-[15px]")}>
          {ui.title(firstName)}
        </h2>
        {claims.length > 0 && <span className="text-[12.5px] tabular-nums text-subtle">{claims.length}</span>}
      </header>
      {claims.length === 0 ? (
        <p className="px-5 pb-4 pt-1 text-[13px] text-subtle">Nothing personal on record. Leave it that way unless they share something.</p>
      ) : (
        <ul className={clsx("px-5", variant === "timeline" ? "pb-1 pt-2" : "divide-y divide-border")}>
          {shown.map((c, i) => (
            <ClaimRow key={c.id} claim={c} last={i === shown.length - 1} {...props} />
          ))}
        </ul>
      )}
      {(hidden > 0 || expanded) && claims.length > preview ? (
        <button
          onClick={() => setExpanded((e) => !e)}
          className="w-full rounded-b-2xl border-t border-border px-5 py-2.5 text-left text-[13px] font-medium text-accent hover:bg-surface-2/60"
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

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

const monthYear = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });

function ClaimRow(props: SectionProps & { claim: Claim; last: boolean }) {
  const { claim, section, variant, isFresh, correcting, setCorrecting, pendingClaims, onCorrected, contactId, last } = props;
  const fresh = isFresh(claim);
  const open = correcting === claim.id;
  const pending = pendingClaims[claim.id] !== undefined;
  const urgent = claim.urgency === "high";
  const small = variant !== "list" && variant !== "timeline";

  const body = (
    <>
      {claim.label ? (
        <>
          <p className={clsx("font-semibold leading-snug text-text", small ? "text-[13.5px]" : "text-[14.5px]")}>{claim.label}</p>
          <p className={clsx("mt-0.5 leading-relaxed text-muted", small ? "text-[13px]" : "text-[14px]")}>{claim.text}</p>
        </>
      ) : (
        <p className={clsx("leading-relaxed text-text", small ? "text-[13.5px]" : "text-[14.5px]")}>{claim.text}</p>
      )}
      <ClaimMeta {...props} fresh={fresh} />
    </>
  );

  const pencil = (
    <IconButton
      label="Correct this"
      onClick={() => setCorrecting(open ? null : claim.id)}
      className={clsx("-mr-1.5 shrink-0 md:opacity-0 md:focus:opacity-100 md:group-hover:opacity-100", open && "md:opacity-100")}
    >
      <PencilLine className="size-4" />
    </IconButton>
  );

  const extras = (
    <>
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
    </>
  );

  if (variant === "timeline") {
    return (
      <li id={`claim-${claim.id}`} className={clsx("group relative flex scroll-mt-24 gap-4", fresh && "flash -mx-3 rounded-lg px-3")}>
        <div className="w-[68px] shrink-0 pt-0.5 text-right text-[12.5px] font-medium tabular-nums text-subtle">
          {claim.asOf ? monthYear(claim.asOf) : "Undated"}
        </div>
        <div className="relative flex w-3 shrink-0 justify-center">
          <span className="mt-1.5 size-2.5 rounded-full border-2 border-accent bg-surface" aria-hidden />
          {!last && <span className="absolute bottom-0 top-5 w-px bg-border" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1 pb-5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">{body}</div>
            {!props.readOnly && pencil}
          </div>
          {extras}
        </div>
      </li>
    );
  }

  const lead =
    variant === "people" && claim.person ? (
      <span
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11.5px] font-semibold text-muted"
        aria-hidden
      >
        {initials(claim.person)}
      </span>
    ) : variant === "questions" ? (
      <span className="mt-[3px] flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-bold text-accent" aria-hidden>
        ?
      </span>
    ) : null;

  return (
    <li
      id={`claim-${claim.id}`}
      className={clsx("group relative scroll-mt-24 py-3.5", fresh && "flash -mx-3 rounded-lg px-3")}
    >
      {urgent && <span className="absolute -left-5 bottom-3.5 top-3.5 w-[3px] rounded-r bg-danger" aria-hidden />}
      <div className="flex items-start gap-3">
        {lead}
        <div className="min-w-0 flex-1">
          {variant === "people" && claim.person ? (
            <>
              <p className="text-[13.5px] font-semibold leading-snug text-text">{claim.person}</p>
              {claim.label && <p className="text-[12.5px] font-medium text-accent">{claim.label}</p>}
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{claim.text}</p>
              <ClaimMeta {...props} fresh={fresh} />
            </>
          ) : (
            body
          )}
        </div>
        {!props.readOnly && pencil}
      </div>
      {extras}
    </li>
  );
}

const SOURCE_ICON = { email: Mail, transcript: Mic, note: StickyNote } as const;

function ClaimMeta({
  claim,
  section,
  firstName,
  refs,
  visible,
  onOpenSources,
  fresh,
}: SectionProps & { claim: Claim; fresh: boolean }) {
  const mine = visible(claim.sources);
  const byType = (["email", "transcript", "note"] as const)
    .map((t) => ({ t, n: mine.filter((r) => refs[r]?.type === t).length }))
    .filter((x) => x.n > 0);
  const locked = mine.filter((r) => refs[r]?.restricted).length;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-subtle">
      {fresh && <span className="rounded-full bg-accent-soft px-1.5 py-px text-[11.5px] font-medium text-accent">Updated</span>}
      {claim.urgency === "high" && (
        <span className="rounded-full bg-danger-soft px-1.5 py-px text-[11.5px] font-medium text-danger">Time-sensitive</span>
      )}
      {claim.confidence === "low" && (
        <span className="rounded-full bg-warn-soft px-1.5 py-px text-[11.5px] font-medium text-warn">Unconfirmed</span>
      )}
      <span className={clsx(claim.basis === "correction" && "font-medium text-accent")}>
        {section === "openQuestions" && !claim.sources.length ? "Gap in the record" : attribution(claim.basis, firstName)}
        {claim.asOf && section !== "changes" && <> · {formatDate(claim.asOf)}</>}
      </span>
      {mine.length > 0 && (
        <button
          onClick={() => onOpenSources({ title: claim.label || claim.text, refs: mine, query: claim.text })}
          className="inline-flex items-center gap-2 rounded-md border border-border px-1.5 py-px font-medium text-muted transition-colors hover:border-border-strong hover:text-text"
          aria-label={`Open ${plural(mine.length, "source")}`}
        >
          {byType.map(({ t, n }) => {
            const I = SOURCE_ICON[t];
            return (
              <span key={t} className="inline-flex items-center gap-1">
                <I className="size-3" aria-hidden />
                {n}
              </span>
            );
          })}
          {locked > 0 && (
            <span className="inline-flex items-center gap-1 text-subtle" title={`${locked} you can't open`}>
              <Lock className="size-3" aria-hidden />
              {locked}
            </span>
          )}
        </button>
      )}
    </div>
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
