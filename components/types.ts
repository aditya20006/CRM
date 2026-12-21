import type { Claim, Profile, SectionKey, VersionDiff } from "@/lib/types";

export type { Claim, Profile, SectionKey, VersionDiff };

export interface User {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface ContactListItem {
  id: string;
  name: string;
  company: string;
  title: string;
  version: number | null;
  updated_at: string | null;
  last_error: string | null;
  locked: boolean;
  queued: number;
}

export interface RefInfo {
  type: "email" | "transcript" | "note";
  date: string | null;
  label: string;
  /** Team view: a source the reader can't open. Only kind, date and owner are known. */
  restricted?: boolean;
}

export interface ContactState {
  contact: { id: string; name: string; email: string; company: string; title: string; phone: string };
  profile: Profile | null;
  /** The signed-in teammate has no emails, meetings or notes with this contact. */
  empty: boolean;
  /** What this teammate's profile is built from. */
  activity: { emails: number; meetings: number; notes: number; lastContact: string | null };
  version: number;
  updatedAt: string | null;
  lastChange: { summary: string; created_at: string; mode: string } | null;
  refs: Record<string, RefInfo>;
  /** "team" for the shared team profile. */
  view?: "team" | "mine";
  status: {
    working: boolean;
    pending: number;
    failed: number;
    lastError: string | null;
    llmConfigured: boolean;
    model: string;
  };
}

export interface ChangeRow {
  id: number;
  kind: string;
  ref_id: string | null;
  label: string;
  status: "pending" | "processing" | "done" | "skipped" | "failed";
  detail: string | null;
  version: number | null;
  created_at: string;
  processed_at: string | null;
}

export interface VersionRow {
  id: number;
  version: number;
  summary: string;
  diff: VersionDiff | null;
  trigger: { id: number; kind: string; label: string }[] | null;
  mode: "build" | "update" | "rules" | "noop";
  tokens_in: number;
  tokens_out: number;
  model: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface ActivityData {
  versions: VersionRow[];
  changes: ChangeRow[];
  totals: { tokens_in: number; tokens_out: number; calls: number };
}

export interface NoteRow {
  id: string;
  authorId: string;
  author: string;
  kind: "NOTE" | "FEEDBACK";
  text: string | null;
  targetClaimId: string | null;
  at: string;
  edited: boolean;
  mine: boolean;
}

export interface SourceDetail {
  ref: string;
  /** A team-profile citation the reader can't open: metadata only, no title text, body or lines. */
  restricted?: boolean;
  type: "email" | "transcript" | "note";
  owners: string[];
  title: string;
  date: string | null;
  meta: { label: string; value: string }[];
  body?: string;
  context?: { ordinal: number; speaker: string; text: string; focus: boolean }[];
  speakerNote?: string;
  deleted?: boolean;
  edited?: boolean;
}

export interface IncomingEvent {
  id: string;
  type: string;
  occurredAt: string;
  title: string;
  detail: string;
  contactName: string | null;
  appliedAt: string | null;
}
