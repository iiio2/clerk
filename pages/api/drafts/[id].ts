import { z } from "zod";

import { ApiError, methodHandler } from "@/lib/api";
import { getDb } from "@/lib/db";

const Q = z.object({ id: z.uuid() });

export default methodHandler({
  async GET(req, res) {
    const { id } = Q.parse(req.query);
    const db = getDb();
    const draft = await db.execute({
      sql: `SELECT id, matter_id, draft_type, content_json, content_md, model,
                   rules_used, status, created_at FROM drafts WHERE id = ?`,
      args: [id],
    });
    if (draft.rows.length === 0) throw new ApiError(404, "draft_not_found");

    const cits = await db.execute({
      sql: `SELECT id, chunk_id, section, field_path FROM draft_citations WHERE draft_id = ?`,
      args: [id],
    });

    // Lookup table for citation chunks (so a UI can show source text on hover).
    const chunkIds = [...new Set(cits.rows.map((r) => String(r.chunk_id)))];
    let chunksLookup: Record<string, unknown> = {};
    if (chunkIds.length > 0) {
      const placeholders = chunkIds.map(() => "?").join(",");
      const chunks = await db.execute({
        sql: `SELECT c.id, c.text, c.page_num, c.page_end, c.doc_id, d.filename
              FROM chunks c JOIN documents d ON d.id = c.doc_id
              WHERE c.id IN (${placeholders})`,
        args: chunkIds,
      });
      chunksLookup = Object.fromEntries(
        chunks.rows.map((row) => [
          String(row.id),
          {
            text: row.text,
            page_num: row.page_num,
            page_end: row.page_end,
            doc_id: row.doc_id,
            filename: row.filename,
          },
        ]),
      );
    }

    const draftRow = draft.rows[0];
    res.status(200).json({
      draft: {
        ...draftRow,
        content_json: JSON.parse(String(draftRow.content_json)),
        rules_used: draftRow.rules_used ? JSON.parse(String(draftRow.rules_used)) : [],
      },
      citations: cits.rows,
      chunks_lookup: chunksLookup,
    });
  },
});
