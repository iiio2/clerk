import { z } from "zod";

import { ApiError, methodHandler, parseBody } from "@/lib/api";
import { getDb } from "@/lib/db";

const Q = z.object({ id: z.uuid() });
const Body = z.object({
  active: z.boolean().optional(),
  weight: z.number().min(0).max(5).optional(),
});

export default methodHandler({
  async PATCH(req, res) {
    const { id } = Q.parse(req.query);
    const body = parseBody(Body, req.body);
    if (body.active === undefined && body.weight === undefined) {
      throw new ApiError(400, "no_fields_to_update");
    }
    const sets: string[] = [];
    const args: Array<string | number | null> = [];
    if (body.active !== undefined) {
      sets.push("active = ?");
      args.push(body.active ? 1 : 0);
    }
    if (body.weight !== undefined) {
      sets.push("weight = ?");
      args.push(body.weight);
    }
    args.push(id);
    const db = getDb();
    const r = await db.execute({
      sql: `UPDATE style_rules SET ${sets.join(", ")} WHERE id = ?`,
      args,
    });
    if (r.rowsAffected === 0) throw new ApiError(404, "rule_not_found");
    const updated = await db.execute({
      sql: `SELECT id, rule_text, rationale, source_edit_id, weight, active, created_at
            FROM style_rules WHERE id = ?`,
      args: [id],
    });
    res.status(200).json({ rule: updated.rows[0] });
  },
});
