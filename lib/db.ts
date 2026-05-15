import { createClient, type Client, type InArgs } from "@libsql/client";
import path from "node:path";
import fs from "node:fs";

import { DATA_DIR } from "@/lib/storage";

const DB_FILENAME = "clerk.db";

let _client: Client | null = null;
let _migrated = false;

function dbUrl(): string {
  const filePath = path.join(DATA_DIR, DB_FILENAME);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return `file:${filePath}`;
}

export function getDb(): Client {
  if (_client) return _client;
  _client = createClient({ url: dbUrl() });
  return _client;
}

export async function ensureMigrated(): Promise<void> {
  if (_migrated) return;
  const db = getDb();
  await db.executeMultiple(MIGRATIONS);
  _migrated = true;
}

/**
 * Wraps a series of statements in a single immediate transaction.
 * libsql exposes batch() which runs all statements atomically — that's what
 * we use everywhere we need atomicity (e.g. insert draft + citations).
 */
export async function batch(
  statements: Array<{ sql: string; args?: InArgs }>,
): Promise<void> {
  const db = getDb();
  await db.batch(statements, "write");
}

export const EMBEDDING_DIM = 1024;

// `vector_top_k` requires the index name and returns rowids of the closest
// rows. We then JOIN back to chunks. Index built with `libsql_vector_idx`.
const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS matters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL REFERENCES matters(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('uploaded','rasterizing','ocring','extracting','chunking','embedding','ready','error')),
  error TEXT,
  page_count INTEGER,
  storage_path TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL DEFAULT (unixepoch()),
  ready_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_documents_matter ON documents(matter_id);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);

CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_num INTEGER NOT NULL,
  image_path TEXT NOT NULL,
  extracted_text TEXT,
  ocr_model TEXT,
  ocr_confidence REAL,
  ocred_at INTEGER,
  UNIQUE(doc_id, page_num)
);
CREATE INDEX IF NOT EXISTS idx_pages_doc ON pages(doc_id);

CREATE TABLE IF NOT EXISTS extractions (
  doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  fields_json TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_num INTEGER NOT NULL,
  page_end INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  token_count INTEGER NOT NULL,
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  embedding F32_BLOB(1024)
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON chunks(libsql_vector_idx(embedding));

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, content='chunks', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES('delete', old.rowid, old.text);
END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES('delete', old.rowid, old.text);
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  matter_id TEXT NOT NULL REFERENCES matters(id) ON DELETE CASCADE,
  draft_type TEXT NOT NULL CHECK (draft_type IN ('case_fact_summary')),
  content_json TEXT NOT NULL,
  content_md TEXT NOT NULL,
  model TEXT NOT NULL,
  rules_used TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','edited','superseded')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_drafts_matter ON drafts(matter_id);

CREATE TABLE IF NOT EXISTS draft_citations (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  chunk_id TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  field_path TEXT
);
CREATE INDEX IF NOT EXISTS idx_citations_draft ON draft_citations(draft_id);

CREATE TABLE IF NOT EXISTS edits (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  original_content TEXT NOT NULL,
  edited_content TEXT NOT NULL,
  diff_unified TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_edits_draft ON edits(draft_id);

CREATE TABLE IF NOT EXISTS style_rules (
  id TEXT PRIMARY KEY,
  rule_text TEXT NOT NULL,
  rationale TEXT,
  source_edit_id TEXT REFERENCES edits(id) ON DELETE SET NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_rules_active ON style_rules(active, weight DESC);
`;
