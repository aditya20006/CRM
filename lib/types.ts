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
  role: { title: "Role & scope", empty: "No role details in the record yet." },
  relationships: { title: "Key relationships", empty: "No relationships identified yet." },
  goals: { title: "Goals & priorities", empty: "No stated goals yet." },
  concerns: { title: "Concerns & risks", empty: "No concerns raised so far." },
  communication: { title: "Communication & working style", empty: "No stated preferences yet." },
  personal: { title: "Personal details", empty: "Nothing personal in the record. Leave this to them." },
  changes: { title: "What has changed", empty: "No changes in direction recorded." },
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
});
export type LlmClaim = z.infer<typeof LlmClaimSchema>;

const sectionArray = z.array(z.unknown()).catch([]).default([]);

export const LlmFullSchema = z.object({
  summary: z.object({ text: z.string().min(10), sources: sourcesSchema.default([]) }),
  sections: z.object(Object.fromEntries(SECTION_KEYS.map((k) => [k, sectionArray])) as Record<SectionKey, typeof sectionArray>),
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
}

export interface Profile {
  summary: { text: string; sources: string[]; updatedIn: number };
  sections: Record<SectionKey, Claim[]>;
  nextId: number;
}

export interface VersionDiff {
  added: { section: SectionKey; text: string }[];
  updated: { section: SectionKey; before: string; after: string }[];
  removed: { section: SectionKey; text: string; reason: string }[];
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
