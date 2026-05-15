import { z } from "zod";

import { ApiError, methodHandler } from "@/lib/api";
import { getDb } from "@/lib/db";

const IdQuery = z.object({ id: z.string().uuid() });

export default methodHandler({
  async GET(req, res) {
    const { id } = IdQuery.parse(req.query);
    const db = getDb();
    const matter = await db.execute({
      sql: "SELECT id, name, created_at FROM matters WHERE id = ?",
      args: [id],
    });
    if (matter.rows.length === 0) throw new ApiError(404, "matter_not_found");
    const docs = await db.execute({
      sql: `SELECT id, filename, mime, status, page_count, uploaded_at, ready_at, error
            FROM documents WHERE matter_id = ? ORDER BY uploaded_at DESC`,
      args: [id],
    });
    res.status(200).json({ matter: matter.rows[0], documents: docs.rows });
  },
});
