import { z } from "zod";

import { methodHandler, parseBody } from "@/lib/api";
import { applyEdit } from "@/lib/edits";

const Q = z.object({ id: z.uuid() });
const Body = z.object({
  edited_content: z.string().min(1).max(200_000),
});

export const config = { api: { responseLimit: false } };

export default methodHandler({
  async POST(req, res) {
    const { id } = Q.parse(req.query);
    const { edited_content } = parseBody(Body, req.body);
    const result = await applyEdit(id, edited_content);
    res.status(200).json({
      edit_id: result.editId,
      rules_extracted: result.rules,
    });
  },
});
