import { getDb } from "@/lib/db";
import { embedQuery, vectorLiteral } from "@/lib/embeddings";

export type Hit = {
  chunk_id: string;
  doc_id: string;
  filename: string;
  page_num: number;
  page_end: number;
  text: string;
  score: number;
};

const RRF_K = 60;

export async function vectorSearch(
  matterId: string,
  query: string,
  k: number,
): Promise<Hit[]> {
  const vec = await embedQuery(query);
  const db = getDb();
  // `vector_top_k` returns rowids ordered by ANN distance.
  // We over-fetch (k * 4) so the matter filter still has candidates, then trim.
  const sql = `
    WITH knn AS (
      SELECT id AS chunk_id FROM vector_top_k('idx_chunks_embedding', vector32(?), ?)
    )
    SELECT c.id AS chunk_id, c.doc_id, c.page_num, c.page_end, c.text, d.filename,
           vector_distance_cos(c.embedding, vector32(?)) AS distance
    FROM knn JOIN chunks c ON c.rowid = knn.chunk_id
             JOIN documents d ON d.id = c.doc_id
    WHERE d.matter_id = ?
    ORDER BY distance ASC
    LIMIT ?`;
  const vecLit = vectorLiteral(vec);
  const r = await db.execute({ sql, args: [vecLit, k * 4, vecLit, matterId, k] });
  return r.rows.map((row) => ({
    chunk_id: String(row.chunk_id),
    doc_id: String(row.doc_id),
    filename: String(row.filename),
    page_num: Number(row.page_num),
    page_end: Number(row.page_end),
    text: String(row.text),
    score: 1 - Number(row.distance),
  }));
}

export async function bm25Search(
  matterId: string,
  query: string,
  k: number,
): Promise<Hit[]> {
  const db = getDb();
  const sql = `
    SELECT c.id AS chunk_id, c.doc_id, c.page_num, c.page_end, c.text, d.filename,
           chunks_fts.rank AS rank
    FROM chunks_fts
    JOIN chunks c ON c.rowid = chunks_fts.rowid
    JOIN documents d ON d.id = c.doc_id
    WHERE chunks_fts MATCH ? AND d.matter_id = ?
    ORDER BY rank
    LIMIT ?`;
  const r = await db.execute({ sql, args: [sanitizeFtsQuery(query), matterId, k] });
  return r.rows.map((row) => ({
    chunk_id: String(row.chunk_id),
    doc_id: String(row.doc_id),
    filename: String(row.filename),
    page_num: Number(row.page_num),
    page_end: Number(row.page_end),
    text: String(row.text),
    score: -Number(row.rank),
  }));
}

export async function hybridSearch(
  matterId: string,
  query: string,
  k: number,
): Promise<Hit[]> {
  const [vec, bm] = await Promise.all([
    vectorSearch(matterId, query, k).catch(() => [] as Hit[]),
    bm25Search(matterId, query, k).catch(() => [] as Hit[]),
  ]);
  const fused = new Map<string, Hit & { fused: number }>();
  rankFuse(vec, fused);
  rankFuse(bm, fused);
  return [...fused.values()]
    .sort((a, b) => b.fused - a.fused)
    .slice(0, k)
    .map(({ fused: _, ...rest }) => ({ ...rest, score: rest.score }));
}

function rankFuse(hits: Hit[], acc: Map<string, Hit & { fused: number }>): void {
  hits.forEach((h, idx) => {
    const rrf = 1 / (RRF_K + idx + 1);
    const existing = acc.get(h.chunk_id);
    if (existing) {
      existing.fused += rrf;
    } else {
      acc.set(h.chunk_id, { ...h, fused: rrf });
    }
  });
}

/** FTS5 query strings can't contain raw special chars. Best-effort sanitize. */
function sanitizeFtsQuery(q: string): string {
  const cleaned = q
    .replace(/["()*]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 1);
  if (cleaned.length === 0) return '""';
  return cleaned.join(" OR ");
}
