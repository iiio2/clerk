import { z } from "zod";

import { ApiError, methodHandler } from "@/lib/api";
import { getDb } from "@/lib/db";

const Q = z.object({ id: z.uuid() });

export default methodHandler({
  async GET(req, res) {
    const { id } = Q.parse(req.query);
    const db = getDb();
    const doc = await db.execute({
      sql: `SELECT id, matter_id, filename, mime, byte_size, status, error, page_count,
                   uploaded_at, ready_at FROM documents WHERE id = ?`,
      args: [id],
    });
    if (doc.rows.length === 0) throw new ApiError(404, "document_not_found");
    const pages = await db.execute({
      sql: `SELECT page_num, ocr_confidence,
                   CASE WHEN extracted_text IS NULL THEN 0 ELSE 1 END AS has_text
            FROM pages WHERE doc_id = ? ORDER BY page_num`,
      args: [id],
    });
    const extraction = await db.execute({
      sql: `SELECT fields_json, model, created_at FROM extractions WHERE doc_id = ?`,
      args: [id],
    });
    const extractionRow = extraction.rows[0];
    res.status(200).json({
      document: doc.rows[0],
      pages: pages.rows,
      extraction: extractionRow
        ? {
            fields: JSON.parse(String(extractionRow.fields_json)),
            model: extractionRow.model,
            created_at: extractionRow.created_at,
          }
        : null,
    });
  },
});
