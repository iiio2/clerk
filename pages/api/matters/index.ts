import { randomUUID } from "node:crypto";

import { z } from "zod";

import { methodHandler, parseBody } from "@/lib/api";
import { getDb } from "@/lib/db";

const CreateBody = z.object({
  name: z.string().min(1).max(200),
});

export default methodHandler({
  async POST(req, res) {
    const { name } = parseBody(CreateBody, req.body);
    const id = randomUUID();
    const db = getDb();
    await db.execute({
      sql: "INSERT INTO matters(id, name) VALUES (?, ?)",
      args: [id, name],
    });
    const row = await db.execute({
      sql: "SELECT id, name, created_at FROM matters WHERE id = ?",
      args: [id],
    });
    res.status(201).json(row.rows[0]);
  },

  async GET(_req, res) {
    const db = getDb();
    const r = await db.execute(
      "SELECT id, name, created_at FROM matters ORDER BY created_at DESC",
    );
    res.status(200).json({ matters: r.rows });
  },
});
