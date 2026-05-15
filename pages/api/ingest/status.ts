import { z } from "zod";

import { ApiError, methodHandler } from "@/lib/api";
import { getDb } from "@/lib/db";

const Q = z.object({ document_id: z.uuid() });

export default methodHandler({
  async GET(req, res) {
    const { document_id } = Q.parse(req.query);
    const db = getDb();
    const doc = await db.execute({
      sql: `SELECT id, status, error, page_count, ready_at FROM documents WHERE id = ?`,
      args: [document_id],
    });
    if (doc.rows.length === 0) throw new ApiError(404, "document_not_found");
    const counts = await db.execute({
      sql: `SELECT
              (SELECT COUNT(*) FROM pages WHERE doc_id = ? AND extracted_text IS NOT NULL) AS pages_ocred,
              (SELECT COUNT(*) FROM chunks WHERE doc_id = ?) AS chunks,
              (SELECT COUNT(*) FROM chunks WHERE doc_id = ? AND embedding IS NOT NULL) AS embedded`,
      args: [document_id, document_id, document_id],
    });
    const c = counts.rows[0];
    res.status(200).json({
      document_id,
      status: doc.rows[0].status,
      error: doc.rows[0].error,
      page_count: doc.rows[0].page_count,
      ready_at: doc.rows[0].ready_at,
      pages_ocred: Number(c.pages_ocred),
      chunks: Number(c.chunks),
      embedded: Number(c.embedded),
    });
  },
});
