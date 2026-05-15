import { z } from "zod";

import { methodHandler, parseBody } from "@/lib/api";
import { generateCaseFactSummary } from "@/lib/draft";

const Body = z.object({
  matter_id: z.uuid(),
  draft_type: z.literal("case_fact_summary").optional().default("case_fact_summary"),
});

export const config = { api: { responseLimit: false } };

export default methodHandler({
  async POST(req, res) {
    const { matter_id } = parseBody(Body, req.body);
    const { draftId, content, contentMd, citations } = await generateCaseFactSummary(matter_id);
    res.status(200).json({
      draft_id: draftId,
      content_json: content,
      content_md: contentMd,
      citations,
    });
  },
});
