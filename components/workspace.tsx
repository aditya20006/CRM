"use client";

import clsx from "clsx";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useTheme } from "next-themes";
import { CalendarDays, CircleAlert, Inbox, Lock, LogOut, Menu, Monitor, Moon, RotateCcw, Sun, Users, X } from "lucide-react";
import { ViewerContext, fetcher, useViewer } from "@/lib/client";
import { Avatar, Spinner } from "./ui";
import { ToastProvider } from "./toast";
import { ProfileBody, ProfileHeader, type SourceRequest } from "./profile-view";
import { HistoryTab, NotesTab } from "./contact-tabs";
import { SourceDrawer } from "./source-drawer";
import { CalendarView } from "./calendar-view";

type PageTab = "profile" | "team" | "history" | "notes";

function PageTabs({
  value,
  onChange,
  items,
}: {
  value: PageTab;
  onChange: (v: PageTab) => void;
  items: { value: PageTab; label: string }[];
}) {
  return (
    <div role="tablist" className="sticky top-12 z-10 -mx-1 mb-6 mt-5 flex gap-6 md:top-0 border-b border-border bg-bg px-1 pt-2">
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={clsx(
            "-mb-px border-b-2 pb-2.5 text-[14px] font-medium transition-colors",
            value === it.value ? "border-text text-text" : "border-transparent text-muted hover:text-text",
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
import { IncomingDialog, LogActivityDialog, ResetDialog } from "./dialogs";
import type { ContactListItem, ContactState, User } from "./types";

export function Workspace({ contactId, viewerId }: { contactId: string | null; viewerId: string }) {
  // Client-only: theme and relative times depend on the browser.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <ViewerContext.Provider value={{ viewerId, setViewerId: () => {} }}>
      <ToastProvider>{mounted ? <Shell contactId={contactId} /> : null}</ToastProvider>
    </ViewerContext.Provider>
  );
}

function Shell({ contactId }: { contactId: string | null }) {
  const { mutate: globalMutate } = useSWRConfig();
  const [tab, setTab] = useState<PageTab>("profile");
  const [sources, setSources] = useState<SourceRequest | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [incomingOpen, setIncomingOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const { data: boot, mutate: mutateBoot } = useSWR<{ users: User[]; contacts: ContactListItem[] }>(
    "/api/bootstrap",
    fetcher,
    { refreshInterval: (d) => (d?.contacts.some((c) => c.locked || c.queued > 0) ? 2500 : 20000) },
  );
  const { data: state, error, mutate } = useSWR<ContactState>(contactId ? `/api/contacts/${contactId}` : null, fetcher, {
    refreshInterval: (d) => (!d || d.status.working || d.status.pending > 0 ? 1500 : 15000),
  });
  const { data: incoming, mutate: mutateIncoming } = useSWR<{ events: { appliedAt: string | null }[] }>(
    "/api/live-events",
    fetcher,
  );
  const unsynced = incoming?.events.filter((e) => !e.appliedAt).length ?? 0;

  useEffect(() => {
    setSources(null);
    setTab("profile");
  }, [contactId]);

  const refreshAll = useCallback(() => {
    mutate();
    mutateBoot();
    globalMutate((key) => typeof key === "string" && key.startsWith(`/api/contacts/${contactId}/`));
  }, [mutate, mutateBoot, globalMutate, contactId]);

  const working = Boolean(state && (state.status.working || state.status.pending > 0));
  const firstName = state?.contact.name.split(" ")[0] ?? "";

  const sidebarProps: SidebarProps = {
    contacts: boot?.contacts ?? [],
    users: boot?.users ?? [],
    activeId: contactId,
    unsynced,
    onOpenIncoming: () => setIncomingOpen(true),
    onReset: () => setResetOpen(true),
  };
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  return (
    <div className="flex h-dvh overflow-hidden">
      <Sidebar {...sidebarProps} />
      <MobileDrawer {...sidebarProps} open={menuOpen} onClose={closeMenu} />

      <main className="scroll-thin min-w-0 flex-1 overflow-y-auto">
        <MobileTopBar
          title={contactId ? (state?.contact.name ?? "") : "Calendar"}
          unsynced={unsynced}
          onMenu={() => setMenuOpen(true)}
          onOpenIncoming={() => setIncomingOpen(true)}
        />
        <div className={clsx("mx-auto w-full px-4 pb-16 pt-5 sm:px-8 md:pt-8", contactId ? "max-w-6xl" : "max-w-5xl")}>
          {!contactId ? (
            <CalendarView />
          ) : error ? (
            <p className="text-[14px] text-danger">{error.message}</p>
          ) : !state ? (
            <p className="flex items-center gap-2 text-[14px] text-muted">
              <Spinner className="size-4" /> Loading
            </p>
          ) : (
            <>
              <ProfileHeader state={state} onLogActivity={() => setLogOpen(true)} onChanged={refreshAll} />
              <PageTabs
                value={tab}
                onChange={setTab}
                items={[
                  { value: "profile", label: "Profile" },
                  { value: "team", label: "Team view" },
                  { value: "history", label: "History" },
                  { value: "notes", label: "Notes" },
                ]}
              />
              {tab === "profile" && (
                <ProfileBody
                  state={state}
                  onOpenSources={setSources}
                  onShowActivity={() => setTab("history")}
                  onChanged={refreshAll}
                />
              )}
              {tab === "team" && (
                <TeamView contactId={contactId} onOpenSources={(r) => setSources({ ...r, contactId })} />
              )}
              {tab === "history" && (
                <div className="max-w-3xl">
                  <HistoryTab contactId={contactId} working={working} onChanged={refreshAll} />
                </div>
              )}
              {tab === "notes" && (
                <div className="max-w-3xl">
                  <NotesTab contactId={contactId} firstName={firstName} working={working} onChanged={refreshAll} />
                </div>
              )}
            </>
          )}
        </div>
      </main>

      <SourceDrawer request={sources} onClose={() => setSources(null)} />

      {state && (
        <LogActivityDialog open={logOpen} onClose={() => setLogOpen(false)} contact={state.contact} onLogged={refreshAll} />
      )}
      <IncomingDialog
        open={incomingOpen}
        onClose={() => setIncomingOpen(false)}
        onApplied={() => {
          mutateIncoming();
          refreshAll();
          globalMutate((key) => typeof key === "string" && (key.startsWith("/api/contacts/") || key === "/api/calendar"));
        }}
      />
      <ResetDialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        onReset={() => {
          mutateIncoming();
          globalMutate(() => true);
        }}
      />
    </div>
  );
}

type SidebarProps = {
  contacts: ContactListItem[];
  users: User[];
  activeId: string | null;
  unsynced: number;
  onOpenIncoming: () => void;
  onReset: () => void;
};

function Sidebar(props: SidebarProps) {
  return (
    <nav aria-label="Workspace" className="hidden w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
      <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-[12px] font-bold text-primary-fg">V</span>
        <span className="text-[14px] font-semibold text-text">Veloce</span>
      </div>
      <SidebarContent {...props} />
    </nav>
  );
}

function SidebarContent({ contacts, users, activeId, unsynced, onOpenIncoming, onReset, onNavigate, touch }: SidebarProps & {
  onNavigate?: () => void;
  touch?: boolean;
}) {
  const row = touch ? "py-2.5" : "py-1.5";
  return (
    <>
      <div className="scroll-thin flex-1 overflow-y-auto px-2 py-3">
        <p className="px-2 pb-1.5 text-[12px] font-medium text-subtle">Contacts</p>
        <ul className="space-y-0.5">
          {contacts.map((c) => {
            const active = c.id === activeId;
            const busy = c.locked || c.queued > 0;
            return (
              <li key={c.id}>
                <Link
                  href={`/contacts/${c.id}`}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={clsx(
                    "flex items-center gap-2.5 rounded-md px-2 transition-colors",
                    row,
                    active ? "bg-surface-2" : "hover:bg-surface-2/70",
                  )}
                >
                  <Avatar name={c.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-text">{c.name}</span>
                    <span className="block truncate text-[12px] text-subtle">{c.company}</span>
                  </span>
                  {busy ? (
                    <Spinner className="size-3 text-muted" />
                  ) : c.last_error ? (
                    <CircleAlert className="size-3.5 text-danger" aria-label="Last update failed" />
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>

        <button
          onClick={() => {
            onNavigate?.();
            onOpenIncoming();
          }}
          className={clsx(
            "mt-4 flex w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] font-medium text-muted transition-colors hover:bg-surface-2/70 hover:text-text",
            row,
          )}
        >
          <Inbox className="size-4" />
          <span className="flex-1">Incoming activity</span>
          {unsynced > 0 && (
            <span className="rounded-full bg-surface-2 px-1.5 text-[11px] font-semibold text-text ring-1 ring-border">{unsynced}</span>
          )}
        </button>
        <Link
          href="/calendar"
          onClick={onNavigate}
          aria-current={activeId === null ? "page" : undefined}
          className={clsx(
            "mt-0.5 flex w-full items-center gap-2.5 rounded-md px-2 text-[13px] font-medium transition-colors",
            row,
            activeId === null ? "bg-surface-2 text-text" : "text-muted hover:bg-surface-2/70 hover:text-text",
          )}
        >
          <CalendarDays className="size-4" />
          Calendar
        </Link>
      </div>

      <div className="space-y-3 border-t border-border p-3">
        <Account users={users} />
        <div className="flex items-center justify-between">
          <ThemeToggle />
          <button
            onClick={() => {
              onNavigate?.();
              onReset();
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-muted hover:bg-surface-2 hover:text-text"
          >
            <RotateCcw className="size-3.5" />
            Reset
          </button>
        </div>
      </div>
    </>
  );
}

/** Phone header: menu button, current page, and the inbox shortcut. */
function MobileTopBar({
  title,
  unsynced,
  onMenu,
  onOpenIncoming,
}: {
  title: string;
  unsynced: number;
  onMenu: () => void;
  onOpenIncoming: () => void;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-12 items-center gap-1 border-b border-border bg-surface/95 px-2 backdrop-blur md:hidden">
      <button
        onClick={onMenu}
        aria-label="Open menu"
        className="flex size-10 items-center justify-center rounded-md text-text hover:bg-surface-2"
      >
        <Menu className="size-5" />
      </button>
      <p className="min-w-0 flex-1 truncate text-[15px] font-semibold text-text">{title}</p>
      <button
        onClick={onOpenIncoming}
        aria-label={unsynced ? `Incoming activity, ${unsynced} new` : "Incoming activity"}
        className="relative flex size-10 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
      >
        <Inbox className="size-5" />
        {unsynced > 0 && (
          <span className="absolute right-1 top-1 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-4 text-white">
            {unsynced}
          </span>
        )}
      </button>
    </header>
  );
}

/** Phone sidebar: slides in from the left over the page. */
function MobileDrawer({ open, onClose, ...props }: SidebarProps & { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  return (
    <div className={clsx("fixed inset-0 z-40 md:hidden", !open && "pointer-events-none")} aria-hidden={!open}>
      <div
        onClick={onClose}
        className={clsx("absolute inset-0 bg-black/40 transition-opacity duration-200", open ? "opacity-100" : "opacity-0")}
      />
      <nav
        aria-label="Workspace"
        className={clsx(
          "absolute inset-y-0 left-0 flex w-[82%] max-w-[300px] flex-col border-r border-border bg-surface shadow-2xl transition-transform duration-200 ease-out",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-border pl-4 pr-1">
          <span className="flex size-6 items-center justify-center rounded-md bg-primary text-[12px] font-bold text-primary-fg">V</span>
          <span className="flex-1 text-[14px] font-semibold text-text">Veloce</span>
          <button
            onClick={onClose}
            aria-label="Close menu"
            className="flex size-10 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
          >
            <X className="size-5" />
          </button>
        </div>
        <SidebarContent {...props} onNavigate={onClose} touch />
      </nav>
    </div>
  );
}

async function signOut() {
  await fetch("/api/auth", { method: "DELETE" });
  window.location.replace("/login");
}

function Account({ users }: { users: User[] }) {
  const { viewerId } = useViewer();
  const me = users.find((u) => u.id === viewerId);
  return (
    <div className="flex items-center gap-2.5">
      {me && <Avatar name={me.name} />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-text">{me?.name ?? " "}</p>
        <p className="truncate text-[12px] text-subtle">{me?.role ?? " "}</p>
      </div>
      <button
        onClick={signOut}
        title="Sign out"
        aria-label="Sign out"
        className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
      >
        <LogOut className="size-3.5" />
      </button>
    </div>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const options = [
    { value: "light", label: "Light theme", Icon: Sun },
    { value: "dark", label: "Dark theme", Icon: Moon },
    { value: "system", label: "System theme", Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label="Theme" className="flex rounded-md border border-border p-0.5">
      {options.map(({ value, label, Icon }) => (
        <button
          key={value}
          role="radio"
          aria-checked={theme === value}
          aria-label={label}
          title={label}
          onClick={() => setTheme(value)}
          className={clsx(
            "flex size-6 items-center justify-center rounded transition-colors",
            theme === value ? "bg-surface-2 text-text" : "text-subtle hover:text-text",
          )}
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}

/**
 * The shared team profile (stretch goal): one profile per contact, built from everyone's emails,
 * meetings and notes. Citations to sources you can't open show a lock and only say what kind of
 * source it is, when, and whose: never its text.
 */
function TeamView({ contactId, onOpenSources }: { contactId: string; onOpenSources: (req: SourceRequest) => void }) {
  const { data: state, error, mutate } = useSWR<ContactState>(`/api/contacts/${contactId}?view=team`, fetcher, {
    refreshInterval: (d) => (!d || d.status.working || d.status.pending > 0 ? 2000 : 15000),
  });
  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3 rounded-xl border border-border bg-surface px-4 py-3">
        <Users className="mt-0.5 size-4 shrink-0 text-accent" />
        <p className="text-[13.5px] leading-relaxed text-muted">
          <span className="font-medium text-text">One profile shared by the whole team</span>, built from everyone&apos;s
          emails, meetings and notes on this account. Citations marked <Lock className="inline size-3 align-[-1px]" /> point
          to a source you can&apos;t open: you see what it is, when and whose it is, never its text. Facts are written in the
          agent&apos;s own words; wording copied from any source is removed before it is saved.
        </p>
      </div>
      {error ? (
        <p className="text-[14px] text-danger">{error.message}</p>
      ) : !state ? (
        <p className="flex items-center gap-2 text-[14px] text-muted">
          <Spinner className="size-4" /> Loading
        </p>
      ) : (
        <ProfileBody state={state} onOpenSources={onOpenSources} onShowActivity={() => {}} onChanged={() => mutate()} />
      )}
    </div>
  );
}
