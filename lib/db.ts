import path from "node:path";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Row = Record<string, any>;

interface Db {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
  driver: "neon" | "pglite";
}

const g = globalThis as unknown as {
  __profileDb?: Promise<Db>;
  __profileDbReady?: Promise<void>;
  /** The schema the ready promise was made for: a changed schema (new code, same process) runs init again. */
  __profileDbSchema?: string;
};

async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url) {
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(url);
    return {
      driver: "neon",
      query: async (text, params = []) => (await sql.query(text, params as any[])) as any,
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const dir =
    process.env.PGLITE_DIR ||
    (process.env.VERCEL ? "/tmp/pglite" : path.join(process.cwd(), ".data", "pglite"));
  const fs = await import("node:fs");
  fs.mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir);
  await pg.waitReady;
  return {
    driver: "pglite",
    query: async (text, params = []) => (await pg.query(text, params as any[])).rows as any,
  };
}

function getDb(): Promise<Db> {
  if (!g.__profileDb) {
    g.__profileDb = createDb().catch((err) => {
      g.__profileDb = undefined;
      throw err;
    });
  }
  return g.__profileDb;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, role text)`,
  `CREATE TABLE IF NOT EXISTS contacts (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, company text, title text, phone text, sort int DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS emails (
    id text PRIMARY KEY, thread_id text, rfc_message_id text UNIQUE, from_email text, from_name text,
    to_emails text, cc_emails text, subject text, sent_at timestamptz, body_text text, clean_text text,
    noise text, is_inbound boolean, attachments jsonb, created_at timestamptz DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS email_mailboxes (email_id text NOT NULL, user_id text NOT NULL, PRIMARY KEY (email_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS contact_email_links (contact_id text NOT NULL, email_id text NOT NULL, PRIMARY KEY (contact_id, email_id))`,
  `CREATE TABLE IF NOT EXISTS meetings (
    id text PRIMARY KEY, transcript_id text, title text, start_at timestamptz, end_at timestamptz, timezone text,
    organizer_name text, attendees jsonb, contact_ids jsonb)`,
  `CREATE TABLE IF NOT EXISTS transcript_entries (
    transcript_id text NOT NULL, meeting_id text NOT NULL, ordinal int NOT NULL, speaker_name text,
    speaker_user_id text, text text, start_time timestamptz, PRIMARY KEY (transcript_id, ordinal))`,
  `CREATE TABLE IF NOT EXISTS insights (
    id text PRIMARY KEY, contact_id text NOT NULL, user_id text, author_name text, kind text, text text,
    previous_text text, target_claim_id text, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz)`,
  // The old shared per-contact profile is gone: every profile belongs to one viewer.
  `DROP TABLE IF EXISTS profiles, profile_versions, changes`,
  `CREATE TABLE IF NOT EXISTS viewer_profiles (
    contact_id text NOT NULL, viewer_id text NOT NULL, version int NOT NULL DEFAULT 0, data jsonb,
    source_hash text, updated_at timestamptz, lock_token text, lock_until timestamptz,
    last_error text, last_error_at timestamptz, PRIMARY KEY (contact_id, viewer_id))`,
  `CREATE TABLE IF NOT EXISTS viewer_profile_versions (
    id serial PRIMARY KEY, contact_id text NOT NULL, viewer_id text NOT NULL, version int NOT NULL, data jsonb,
    summary text, diff jsonb, trigger jsonb, mode text, tokens_in int DEFAULT 0, tokens_out int DEFAULT 0,
    model text, duration_ms int, created_at timestamptz DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS viewer_changes (
    id serial PRIMARY KEY, contact_id text NOT NULL, viewer_id text NOT NULL, kind text NOT NULL, ref_id text,
    label text, payload jsonb, status text NOT NULL DEFAULT 'pending', detail text, version int,
    created_at timestamptz DEFAULT now(), processed_at timestamptz)`,
  `CREATE INDEX IF NOT EXISTS viewer_changes_pair ON viewer_changes (contact_id, viewer_id, status)`,
  // Fact cache: what one source says about one contact, extracted once and shared by every
  // teammate who can see that source. No access list is stored: visibility is computed at
  // assembly time (lib/visibility.ts), so a mailbox or attendee change applies immediately.
  `CREATE TABLE IF NOT EXISTS source_facts (
    id text PRIMARY KEY, contact_id text NOT NULL, source_id text NOT NULL, source_version text NOT NULL,
    data jsonb NOT NULL, extracted_at timestamptz DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS source_facts_src ON source_facts (contact_id, source_id)`,
  `CREATE TABLE IF NOT EXISTS source_extractions (
    contact_id text NOT NULL, source_id text NOT NULL, source_version text NOT NULL, facts int NOT NULL,
    model text, tokens_in int DEFAULT 0, tokens_out int DEFAULT 0, extracted_at timestamptz DEFAULT now(),
    PRIMARY KEY (contact_id, source_id))`,
  // One digest per audience (the exact set of teammates who can see every source in it).
  `CREATE TABLE IF NOT EXISTS cohort_digests (
    contact_id text NOT NULL, audience text NOT NULL, covers jsonb NOT NULL, data jsonb NOT NULL,
    model text, tokens_in int DEFAULT 0, tokens_out int DEFAULT 0, created_at timestamptz DEFAULT now(),
    PRIMARY KEY (contact_id, audience))`,
  `CREATE TABLE IF NOT EXISTS applied_live_events (event_id text PRIMARY KEY, applied_at timestamptz DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text)`,
];

export const ALL_TABLES = [
  "users",
  "contacts",
  "emails",
  "email_mailboxes",
  "contact_email_links",
  "meetings",
  "transcript_entries",
  "insights",
  "viewer_profiles",
  "viewer_profile_versions",
  "viewer_changes",
  "source_facts",
  "source_extractions",
  "cohort_digests",
  "applied_live_events",
  "app_meta",
];

async function init() {
  const db = await getDb();
  for (const stmt of SCHEMA) await db.query(stmt);
  const seeded = await db.query(`SELECT value FROM app_meta WHERE key = 'seeded'`);
  if (seeded.length === 0) {
    const { seedDatabase } = await import("./seed");
    await seedDatabase();
  }
  // Every (contact, teammate) pair has its own profile row.
  await db.query(
    `INSERT INTO viewer_profiles (contact_id, viewer_id, version)
     SELECT c.id, u.id, 0 FROM contacts c CROSS JOIN users u ON CONFLICT DO NOTHING`,
  );
  // Plus one shared team profile per contact (viewer_id 'team', see lib/visibility.ts).
  await db.query(
    `INSERT INTO viewer_profiles (contact_id, viewer_id, version) SELECT c.id, 'team', 0 FROM contacts c ON CONFLICT DO NOTHING`,
  );
}

/** Ensures schema + seed data exist. Safe to call on every request. */
export function ready(): Promise<void> {
  const schema = SCHEMA.join("\n");
  if (g.__profileDbSchema !== schema) {
    g.__profileDbReady = undefined;
    g.__profileDbSchema = schema;
  }
  if (!g.__profileDbReady) {
    g.__profileDbReady = init().catch((err) => {
      g.__profileDbReady = undefined;
      throw err;
    });
  }
  return g.__profileDbReady;
}

/** Raw query without waiting for seed (used by the seeder itself). */
export async function rawQuery<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  const db = await getDb();
  return db.query<T>(text, params);
}

export async function q<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  await ready();
  const db = await getDb();
  return db.query<T>(text, params);
}

export async function q1<T = Row>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

export function resetReadyFlag() {
  g.__profileDbReady = undefined;
}
