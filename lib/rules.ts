import { getDb } from "@/lib/db";

export type StyleRuleRow = {
  id: string;
  rule_text: string;
  rationale: string | null;
  source_edit_id: string | null;
  weight: number;
  active: number;
  created_at: number;
};

export async function loadActiveRules(limit = 20): Promise<StyleRuleRow[]> {
  const db = getDb();
  const r = await db.execute({
    sql: `SELECT id, rule_text, rationale, source_edit_id, weight, active, created_at
          FROM style_rules WHERE active = 1
          ORDER BY weight DESC, created_at DESC
          LIMIT ?`,
    args: [limit],
  });
  return r.rows.map((row) => ({
    id: String(row.id),
    rule_text: String(row.rule_text),
    rationale: row.rationale ? String(row.rationale) : null,
    source_edit_id: row.source_edit_id ? String(row.source_edit_id) : null,
    weight: Number(row.weight),
    active: Number(row.active),
    created_at: Number(row.created_at),
  }));
}

export async function loadAllRules(): Promise<StyleRuleRow[]> {
  const db = getDb();
  const r = await db.execute(
    `SELECT id, rule_text, rationale, source_edit_id, weight, active, created_at
     FROM style_rules ORDER BY active DESC, weight DESC, created_at DESC`,
  );
  return r.rows.map((row) => ({
    id: String(row.id),
    rule_text: String(row.rule_text),
    rationale: row.rationale ? String(row.rationale) : null,
    source_edit_id: row.source_edit_id ? String(row.source_edit_id) : null,
    weight: Number(row.weight),
    active: Number(row.active),
    created_at: Number(row.created_at),
  }));
}

export function renderRulesForPrompt(rules: StyleRuleRow[]): string {
  if (rules.length === 0) return "";
  const lines = rules.map((r, i) => `${i + 1}. ${r.rule_text}`);
  return `## House style rules learned from prior operator edits

Follow these rules unless they contradict a stronger instruction:

${lines.join("\n")}`;
}
