import { randomUUID } from "node:crypto";
import path from "node:path";

import { batch, getDb } from "@/lib/db";
import { embedTexts, vectorLiteral } from "@/lib/embeddings";
import { chunkDocument } from "@/lib/chunking";
import {
  extractDocFields,
  ocrPageWithClaude,
  rasterizeImage,
  rasterizePdf,
  type RasterizedPage,
} from "@/lib/ocr";

const OCR_CONCURRENCY = 4;

type DocRow = {
  id: string;
  filename: string;
  mime: string;
  status: string;
  storage_path: string;
};

async function loadDoc(docId: string): Promise<DocRow | null> {
  const db = getDb();
  const r = await db.execute({
    sql: `SELECT id, filename, mime, status, storage_path FROM documents WHERE id = ?`,
    args: [docId],
  });
  if (r.rows.length === 0) return null;
  const row = r.rows[0];
  return {
    id: String(row.id),
    filename: String(row.filename),
    mime: String(row.mime),
    status: String(row.status),
    storage_path: String(row.storage_path),
  };
}

async function setStatus(docId: string, status: string, extra: Record<string, unknown> = {}) {
  const db = getDb();
  const sets: string[] = ["status = ?"];
  const args: Array<string | number | null> = [status];
  for (const [k, v] of Object.entries(extra)) {
    sets.push(`${k} = ?`);
    args.push(v as string | number | null);
  }
  args.push(docId);
  await db.execute({
    sql: `UPDATE documents SET ${sets.join(", ")} WHERE id = ?`,
    args,
  });
}

async function setError(docId: string, message: string) {
  await setStatus(docId, "error", { error: message.slice(0, 500) });
}

/** Run a list of async tasks with bounded concurrency. */
async function pool<T>(items: T[], limit: number, worker: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export async function runIngest(docId: string): Promise<void> {
  const doc = await loadDoc(docId);
  if (!doc) throw new Error("document_not_found");
  if (doc.status !== "uploaded" && doc.status !== "error") return;

  try {
    // 1. Rasterize
    await setStatus(docId, "rasterizing");
    const pages = await rasterizePages(doc);
    await persistPages(docId, pages);
    await setStatus(docId, "ocring", { page_count: pages.length });

    // 2. OCR pages (bounded concurrency)
    await pool(pages, OCR_CONCURRENCY, async (p) => {
      const { text, model, confidence } = await ocrPageWithClaude(p.pngPath);
      const db = getDb();
      await db.execute({
        sql: `UPDATE pages SET extracted_text = ?, ocr_model = ?, ocr_confidence = ?, ocred_at = unixepoch()
              WHERE doc_id = ? AND page_num = ?`,
        args: [text, model, confidence, docId, p.pageNum],
      });
    });

    // 3. Document-level extraction
    await setStatus(docId, "extracting");
    const fullText = await assembleDocText(docId);
    const { fields, model } = await extractDocFields(fullText);
    {
      const db = getDb();
      await db.execute({
        sql: `INSERT INTO extractions(doc_id, fields_json, model) VALUES (?, ?, ?)
              ON CONFLICT(doc_id) DO UPDATE SET fields_json = excluded.fields_json, model = excluded.model`,
        args: [docId, JSON.stringify(fields), model],
      });
    }

    // 4. Chunk
    await setStatus(docId, "chunking");
    const pageRows = await loadPageTexts(docId);
    const chunks = chunkDocument(pageRows);

    // Insert chunks (without embeddings yet) so we can read back IDs and FTS triggers fire.
    const chunkIds: string[] = chunks.map(() => randomUUID());
    if (chunks.length > 0) {
      await batch(
        chunks.map((c, i) => ({
          sql: `INSERT INTO chunks(id, doc_id, page_num, page_end, ord, text, token_count, char_start, char_end)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            chunkIds[i],
            docId,
            c.pageStart,
            c.pageEnd,
            c.ord,
            c.text,
            c.tokens,
            c.charStart,
            c.charEnd,
          ],
        })),
      );
    }

    // 5. Embed
    await setStatus(docId, "embedding");
    if (chunks.length > 0) {
      const vectors = await embedTexts(chunks.map((c) => c.text));
      const db = getDb();
      // We update existing rows so FTS triggers don't re-run; one UPDATE per chunk.
      for (let i = 0; i < chunks.length; i++) {
        await db.execute({
          sql: `UPDATE chunks SET embedding = vector32(?) WHERE id = ?`,
          args: [vectorLiteral(vectors[i]), chunkIds[i]],
        });
      }
    }

    // 6. Ready
    await setStatus(docId, "ready", { ready_at: Math.floor(Date.now() / 1000), error: null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[ingest] failed", docId, message);
    await setError(docId, message);
    throw err;
  }
}

async function rasterizePages(doc: DocRow): Promise<RasterizedPage[]> {
  if (doc.mime === "application/pdf" || doc.storage_path.toLowerCase().endsWith(".pdf")) {
    return rasterizePdf(doc.id, doc.storage_path);
  }
  if (doc.mime.startsWith("image/")) {
    return rasterizeImage(doc.id, doc.storage_path);
  }
  throw new Error(`unsupported_mime: ${doc.mime}`);
}

async function persistPages(docId: string, pages: RasterizedPage[]): Promise<void> {
  if (pages.length === 0) return;
  await batch(
    pages.map((p) => ({
      sql: `INSERT INTO pages(id, doc_id, page_num, image_path) VALUES (?, ?, ?, ?)
            ON CONFLICT(doc_id, page_num) DO UPDATE SET image_path = excluded.image_path`,
      args: [randomUUID(), docId, p.pageNum, p.pngPath],
    })),
  );
}

async function loadPageTexts(docId: string): Promise<Array<{ pageNum: number; text: string }>> {
  const db = getDb();
  const r = await db.execute({
    sql: `SELECT page_num, extracted_text FROM pages WHERE doc_id = ? ORDER BY page_num`,
    args: [docId],
  });
  return r.rows.map((row) => ({
    pageNum: Number(row.page_num),
    text: row.extracted_text ? String(row.extracted_text) : "",
  }));
}

async function assembleDocText(docId: string): Promise<string> {
  const pages = await loadPageTexts(docId);
  return pages
    .map((p) => `\n\n--- PAGE ${p.pageNum} ---\n\n${p.text}`)
    .join("")
    .trim();
}

/** Used by upload handler to spawn ingest detached from the HTTP response. */
export function spawnIngest(docId: string): void {
  // Intentionally not awaited; errors are persisted on the document row.
  void Promise.resolve().then(() => runIngest(docId)).catch((err) => {
    console.error("[spawnIngest] crashed", docId, err);
  });
}

// Helper used only for clarity in calling code
export function _docPathExt(p: string): string {
  return path.extname(p);
}
