import { randomUUID } from "node:crypto";

import { createTwoFilesPatch } from "diff";
import { Output, generateText } from "ai";
import { z } from "zod";

import { MODEL_FAST_ID, claudeFast } from "@/lib/anthropic";
import { batch, getDb } from "@/lib/db";

export function diffUnified(original: string, edited: string): string {
  return createTwoFilesPatch("draft.md", "draft.md", original, edited, "before", "after");
}

const RulesSchema = z.object({
  rules: z
    .array(
      z.object({
        rule_text: z
          .string()
          .min(5)
          .max(220)
          .describe("Imperative, specific, reusable rule. <= 220 chars."),
        rationale: z
          .string()
          .min(5)
          .max(300)
          .describe("One-sentence explanation grounded in the observed edit."),
      }),
    )
    .max(5),
});

const RULES_SYSTEM = `You see a draft a junior associate produced and the senior partner's edited version.
Extract 1-5 SHORT, REUSABLE rules a future drafter should follow to avoid the same edits.

Each rule MUST be:
- Specific (not "be clearer" — say WHAT to do, e.g. "always include the docket number in the caption")
- Style or content oriented (e.g. "list parties in the order they appear in the complaint, not alphabetically")
- Phrased as an imperative

If the edits are purely typo fixes, factual corrections, or one-off changes with NO generalizable lesson, output an empty rules array.`;

export type ExtractedRule = { rule_text: string; rationale: string };

export async function extractRulesFromEdit(args: {
  original: string;
  edited: string;
  diff: string;
}): Promise<ExtractedRule[]> {
  const prompt = `## Original draft

\`\`\`md
${args.original}
\`\`\`

## Senior partner's edited version

\`\`\`md
${args.edited}
\`\`\`

## Unified diff

\`\`\`diff
${args.diff}
\`\`\`

Extract reusable rules per the system instructions.`;

  const { output } = await generateText({
    model: claudeFast,
    output: Output.object({ schema: RulesSchema }),
    system: RULES_SYSTEM,
    prompt,
    temperature: 0.2,
  });
  return output.rules;
}

export type AppliedEdit = {
  editId: string;
  rules: Array<{ id: string; rule_text: string; rationale: string }>;
};

export async function applyEdit(draftId: string, editedContent: string): Promise<AppliedEdit> {
  const db = getDb();
  const draft = await db.execute({
    sql: `SELECT id, content_md, status FROM drafts WHERE id = ?`,
    args: [draftId],
  });
  if (draft.rows.length === 0) throw new Error("draft_not_found");
  const row = draft.rows[0];
  const original = String(row.content_md);

  if (editedContent === original) {
    return { editId: "", rules: [] };
  }

  const diff = diffUnified(original, editedContent);
  const editId = randomUUID();

  // First persist the edit + mark draft, even if rule extraction fails later.
  await batch([
    {
      sql: `INSERT INTO edits(id, draft_id, original_content, edited_content, diff_unified)
            VALUES (?, ?, ?, ?, ?)`,
      args: [editId, draftId, original, editedContent, diff],
    },
    {
      sql: `UPDATE drafts SET status = 'edited' WHERE id = ?`,
      args: [draftId],
    },
  ]);

  let extracted: ExtractedRule[] = [];
  try {
    extracted = await extractRulesFromEdit({ original, edited: editedContent, diff });
  } catch (err) {
    console.error("[edits] rule extraction failed", err);
  }

  const rulesOut: AppliedEdit["rules"] = [];
  if (extracted.length > 0) {
    const stmts = extracted.map((r) => {
      const id = randomUUID();
      rulesOut.push({ id, rule_text: r.rule_text, rationale: r.rationale });
      return {
        sql: `INSERT INTO style_rules(id, rule_text, rationale, source_edit_id, weight, active)
              VALUES (?, ?, ?, ?, 1.0, 1)`,
        args: [id, r.rule_text, r.rationale, editId],
      };
    });
    await batch(stmts);
  }

  return { editId, rules: rulesOut };
}
