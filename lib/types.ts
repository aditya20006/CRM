import { z } from "zod";

export const SECTION_KEYS = [
  "role",
  "relationships",
  "goals",
  "concerns",
  "communication",
  "personal",
  "changes",
  "openQuestions",
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_META: Record<SectionKey, { title: string; empty: string }> = {
  role: { title: "Role and responsibilities", empty: "Nothing recorded yet." },
  relationships: { title: "People around them", empty: "Nothing recorded yet." },
  goals: { title: "What they want", empty: "Nothing recorded yet." },
  concerns: { title: "Concerns and risks", empty: "None raised so far." },
  communication: { title: "How to work with them", empty: "Nothing recorded yet." },
  personal: { title: "Personal details", empty: "Nothing recorded." },
  changes: { title: "What has changed", empty: "Nothing has changed direction so far." },
  openQuestions: { title: "Open questions", empty: "No open questions." },
};

export const BASIS = ["contact", "colleague", "teammate", "correction"] as const;
export type Basis = (typeof BASIS)[number];

const looseBasis = z
  .string()
  .transform((v) => {
    const s = v.toLowerCase();
    if (s.includes("correct") || s.includes("feedback")) return "correction" as Basis;
    if (s.includes("colleague") || s.includes("other")) return "colleague" as Basis;
    if (s.includes("team") || s.includes("note") || s.includes("internal")) return "teammate" as Basis;
    return "contact" as Basis;
  })
  .catch("contact" as Basis);

const looseConfidence = z
  .string()
  .transform((v) => (v.toLowerCase().startsWith("l") ? "low" : v.toLowerCase().startsWith("m") ? "medium" : "high"))
  .catch("high" as const);

const sourcesSchema = z
  .union([z.array(z.string()), z.string()])
  .transform((v) => (Array.isArray(v) ? v : v.split(/[,\s]+/)).map((s) => s.trim().replace(/^\[|\]$/g, "")).filter(Boolean))
  .catch([]);

/** What the model returns for a claim. Lenient on purpose: free models drift. */
export const LlmClaimSchema = z.object({
  text: z.string().min(3),
  sources: sourcesSchema.default([]),
  basis: looseBasis.default("contact"),
  confidence: looseConfidence.default("high"),
  asOf: z.string().nullish().catch(null),
  person: z.string().nullish().catch(null),
  urgency: z
    .unknown()
    .transform((v) => (String(v ?? "").toLowerCase().startsWith("h") ? ("high" as const) : ("normal" as const)))
    .catch("normal" as const)
    .default("normal"),
  confidential: z
    .unknown()
    .transform((v) => v === true || String(v).toLowerCase() === "true")
    .catch(false)
    .default(false),
});
export type LlmClaim = z.infer<typeof LlmClaimSchema>;

const sectionArray = z.array(z.unknown()).catch([]).default([]);

export const EVENT_KINDS = ["away", "meeting", "deadline"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** A dated thing to plan around: the contact is away, a meeting is booked, or a deadline they set. */
export const LlmEventSchema = z.object({
  title: z.string().min(2),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}/).nullish().catch(null),
  time: z.string().nullish().catch(null),
  detail: z.string().nullish().catch(null),
  kind: z
    .string()
    .transform((v): EventKind => {
      const s = v.toLowerCase();
      // Freezes and blackout windows are work constraints, not someone being away.
      if (/freeze|blackout|window|deadline|due|milestone/.test(s)) return "deadline";
      if (/\baway\b|unavail|\booo\b|out of office|\btravel|\bleave\b|holiday|vacation/.test(s)) return "away";
      if (/dead|due/.test(s)) return "deadline";
      return "meeting";
    })
    .catch("meeting" as EventKind),
  sources: sourcesSchema.default([]),
  confidential: z
    .unknown()
    .transform((v) => v === true || String(v).toLowerCase() === "true")
    .catch(false)
    .default(false),
});

export interface CalEvent {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  start: string;
  /** YYYY-MM-DD, inclusive; null for a single day. */
  end: string | null;
  /** Free text such as "10:00 CT", when stated. */
  time: string | null;
  /** One sentence: what happened and why it matters to us. */
  detail?: string | null;
  kind: EventKind;
  sources: string[];
  confidential?: boolean;
  updatedIn: number;
}

export const LlmFullSchema = z.object({
  summary: z.object({ text: z.string().min(10), sources: sourcesSchema.default([]) }),
  sections: z.object(Object.fromEntries(SECTION_KEYS.map((k) => [k, sectionArray])) as Record<SectionKey, typeof sectionArray>),
  events: z.array(z.unknown()).catch([]).default([]),
});

export const LlmPatchSchema = z.object({
  changeSummary: z.string().catch("").default(""),
  summary: z.object({ text: z.string().min(10), sources: sourcesSchema.default([]) }).nullish().catch(null),
  ops: z.array(z.unknown()).catch([]).default([]),
});

export const LlmOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), section: z.enum(SECTION_KEYS), claim: LlmClaimSchema }),
  z.object({ op: z.literal("update"), id: z.string(), claim: LlmClaimSchema }),
  z.object({ op: z.literal("remove"), id: z.string(), reason: z.string().catch("").default("") }),
  z.object({ op: z.literal("add_event"), event: LlmEventSchema }),
  z.object({ op: z.literal("remove_event"), id: z.string(), reason: z.string().catch("").default("") }),
]);

export interface Claim {
  id: string;
  text: string;
  sources: string[];
  basis: Basis;
  confidence: "high" | "medium" | "low";
  asOf: string | null;
  person: string | null;
  updatedIn: number;
  /** Deadline soon, an ultimatum or an active blocker. */
  urgency?: "high" | "normal";
  /** Shared in confidence or about one of our teammates: only people who can open a source see it. */
  confidential?: boolean;
}

/** Diff entries for confidential claims carry their sources so history can be filtered per teammate. */
type Restricted = { restricted?: string[] };

export interface Profile {
  summary: { text: string; sources: string[]; updatedIn: number };
  sections: Record<SectionKey, Claim[]>;
  nextId: number;
  /** Calendar items. Older profiles may not have them yet. */
  events?: CalEvent[];
}

export interface VersionDiff {
  added: ({ section: SectionKey; text: string } & Restricted)[];
  updated: ({ section: SectionKey; before: string; after: string } & Restricted)[];
  removed: ({ section: SectionKey; text: string; reason: string } & Restricted)[];
  /** Calendar changes; absent on older versions. */
  eventsAdded?: ({ title: string; when: string } & Restricted)[];
  eventsRemoved?: ({ title: string; when: string; reason: string } & Restricted)[];
  summaryChanged: boolean;
}

export type ChangeKind =
  | "email_added"
  | "transcript_added"
  | "note_added"
  | "note_updated"
  | "note_deleted"
  | "rebuild";

export interface SourceDetail {
  ref: string;
  type: "email" | "transcript" | "note";
  accessible: boolean;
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
