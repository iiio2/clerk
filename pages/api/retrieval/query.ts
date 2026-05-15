import { z } from "zod";

import { methodHandler, parseBody } from "@/lib/api";
import { bm25Search, hybridSearch, vectorSearch } from "@/lib/retrieval";

const Body = z.object({
  matter_id: z.uuid(),
  query: z.string().min(1).max(500),
  k: z.number().int().min(1).max(50).optional().default(8),
  mode: z.enum(["vector", "bm25", "hybrid"]).optional().default("hybrid"),
});

export default methodHandler({
  async POST(req, res) {
    const { matter_id, query, k, mode } = parseBody(Body, req.body);
    let hits;
    if (mode === "vector") hits = await vectorSearch(matter_id, query, k);
    else if (mode === "bm25") hits = await bm25Search(matter_id, query, k);
    else hits = await hybridSearch(matter_id, query, k);
    res.status(200).json({ hits });
  },
});
