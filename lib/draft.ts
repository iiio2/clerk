import { randomUUID } from "node:crypto";

import { Output, generateText } from "ai";
import { z } from "zod";

import { MODEL_SMART_ID, claudeSmart } from "@/lib/anthropic";
import { batch } from "@/lib/db";
import { hybridSearch, type Hit } from "@/lib/retrieval";
import { loadActiveRules, renderRulesForPrompt } from "@/lib/rules";

export const CaseFactSummarySchema = z.object({
  caption: z.object({
    case_name: z.string().nullable(),
    docket_number: z.string().nullable(),
    court: z.string().nullable(),
    citations: z.array(z.string()),
  }),
  parties: z.array(
    z.object({
      name: z.string(),
      role: z.string(),
      counsel: z.string().nullable(),
      citations: z.array(z.string()),
    }),
  ),
  timeline_events: z.array(
    z.object({
      date_iso: z.string(),
      event: z.string(),
      citations: z.array(z.string()),
    }),
  ),
  claims: z.array(
    z.object({
      claim: z.string(),
      against: z.array(z.string()),
      relief_sought: z.string().nullable(),
      citations: z.array(z.string()),
    }),
  ),
  procedural_history: z.array(
    z.object({
      date_iso: z.string().nullable(),
      event: z.string(),
      citations: z.array(z.string()),
    }),
  ),
  key_documents: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      citations: z.array(z.string()),
    }),
  ),
  open_questions: z.array(z.string()),
});

export type CaseFactSummary = z.infer<typeof CaseFactSummarySchema>;

type Section = "parties" | "timeline" | "claims" | "procedural" | "key_documents";

const SECTION_QUERIES: Record<Section, string> = {
  parties:
    "parties involved plaintiff defendant petitioner respondent counsel names roles caption",
  timeline:
    "dates events chronology when filed occurred happened executed signed delivered",
  claims:
    "causes of action claims allegations counts relief sought damages prayer for relief",
  procedural:
    "procedural posture motions filed court rulings orders status hearing scheduling",
  key_documents:
    "exhibits attached documents agreements contracts deeds notices statements",
};

const PER_SECTION_K = 6;

type DraftCitation = { section: string; chunk_id: string; field_path?: string };

export async function generateCaseFactSummary(matterId: string): Promise<{
  draftId: string;
  content: CaseFactSummary;
  contentMd: string;
  citations: DraftCitation[];
}> {
  // 1. Per-section retrieval, deduped union
  const sectionResults = await Promise.all(
    (Object.entries(SECTION_QUERIES) as Array<[Section, string]>).map(async ([sec, q]) => ({
      section: sec,
      hits: await hybridSearch(matterId, q, PER_SECTION_K),
    })),
  );
  const evidenceMap = new Map<string, Hit>();
  for (const { hits } of sectionResults) {
    for (const h of hits) evidenceMap.set(h.chunk_id, h);
  }
  if (evidenceMap.size === 0) {
    throw new Error("no_evidence_for_matter");
  }
  const evidence = [...evidenceMap.values()];

  // 2. Prompt assembly
  const rules = await loadActiveRules();
  const rulesText = renderRulesForPrompt(rules);
  const systemPrompt = buildSystemPrompt(rulesText);
  const userPrompt = buildUserPrompt(evidence);

  // 3. Structured generation via generateText + Output.object
  const { output: object } = await generateText({
    model: claudeSmart,
    output: Output.object({ schema: CaseFactSummarySchema }),
    system: systemPrompt,
    prompt: userPrompt,
    temperature: 0.2,
  });

  // 4. Filter hallucinated chunk ids + collect citations
  const validIds = new Set(evidence.map((e) => e.chunk_id));
  const citations = collectCitations(object, validIds);
  const contentMd = renderSummaryMarkdown(object);

  // 5. Persist (draft + citations atomic)
  const draftId = randomUUID();
  const ruleIds = rules.map((r) => r.id);
  const stmts: Array<{ sql: string; args: Array<string | number | null> }> = [
    {
      sql: `INSERT INTO drafts(id, matter_id, draft_type, content_json, content_md, model, rules_used, status)
            VALUES (?, ?, 'case_fact_summary', ?, ?, ?, ?, 'draft')`,
      args: [
        draftId,
        matterId,
        JSON.stringify(object),
        contentMd,
        MODEL_SMART_ID,
        JSON.stringify(ruleIds),
      ],
    },
    ...citations.map((c) => ({
      sql: `INSERT INTO draft_citations(id, draft_id, chunk_id, section, field_path)
            VALUES (?, ?, ?, ?, ?)`,
      args: [randomUUID(), draftId, c.chunk_id, c.section, c.field_path ?? null],
    })),
  ];
  await batch(stmts);

  return { draftId, content: object, contentMd, citations };
}

function buildSystemPrompt(rulesText: string): string {
  return `You are a legal drafting assistant. Produce a CASE FACT SUMMARY grounded
strictly in the provided source excerpts. Every factual claim must be supportable
by an excerpt. If evidence is missing for a field, output null or empty arrays —
DO NOT INVENT.

For every item you produce, include a \`citations\` array of chunk_ids from
the provided excerpts that directly support that item. Use the chunk_id strings
exactly as given (e.g. "abc123"). If no excerpt supports a particular field,
still emit it (using null / empty array) — but never fabricate a chunk_id.

Tone: factual, concise, professional. No advocacy. No legal conclusions
beyond what the excerpts state.

${rulesText}`.trim();
}

function buildUserPrompt(evidence: Hit[]): string {
  const lines = evidence.map((h) => {
    const pageLabel = h.page_num === h.page_end ? `p.${h.page_num}` : `p.${h.page_num}-${h.page_end}`;
    const header = `[chunk_id=${h.chunk_id} | doc=${h.filename} | ${pageLabel}]`;
    return `${header}\n${h.text}`;
  });
  return `<EXCERPTS>\n\n${lines.join("\n\n")}\n\n</EXCERPTS>`;
}

function collectCitations(obj: CaseFactSummary, valid: Set<string>): DraftCitation[] {
  const out: DraftCitation[] = [];
  const add = (section: string, fieldPath: string, ids: string[]) => {
    for (const id of ids) {
      if (valid.has(id)) out.push({ section, chunk_id: id, field_path: fieldPath });
    }
  };
  add("caption", "caption", obj.caption.citations);
  obj.parties.forEach((p, i) => add("parties", `parties[${i}]`, p.citations));
  obj.timeline_events.forEach((t, i) =>
    add("timeline", `timeline_events[${i}]`, t.citations),
  );
  obj.claims.forEach((c, i) => add("claims", `claims[${i}]`, c.citations));
  obj.procedural_history.forEach((p, i) =>
    add("procedural", `procedural_history[${i}]`, p.citations),
  );
  obj.key_documents.forEach((k, i) =>
    add("key_documents", `key_documents[${i}]`, k.citations),
  );
  return out;
}

export function renderSummaryMarkdown(s: CaseFactSummary): string {
  const lines: string[] = [];
  lines.push("# Case Fact Summary");
  lines.push("");
  lines.push("## Caption");
  lines.push(`- **Case name:** ${s.caption.case_name ?? "_unknown_"}`);
  lines.push(`- **Docket:** ${s.caption.docket_number ?? "_unknown_"}`);
  lines.push(`- **Court:** ${s.caption.court ?? "_unknown_"}`);
  lines.push("");
  lines.push("## Parties");
  if (s.parties.length === 0) {
    lines.push("_None identified._");
  } else {
    for (const p of s.parties) {
      const counsel = p.counsel ? ` — counsel: ${p.counsel}` : "";
      lines.push(`- **${p.name}** (${p.role})${counsel}`);
    }
  }
  lines.push("");
  lines.push("## Timeline of Events");
  if (s.timeline_events.length === 0) lines.push("_None identified._");
  else for (const t of s.timeline_events) lines.push(`- **${t.date_iso}** — ${t.event}`);
  lines.push("");
  lines.push("## Claims");
  if (s.claims.length === 0) lines.push("_None identified._");
  else
    for (const c of s.claims) {
      const against = c.against.length > 0 ? ` against ${c.against.join(", ")}` : "";
      const relief = c.relief_sought ? `; relief sought: ${c.relief_sought}` : "";
      lines.push(`- **${c.claim}**${against}${relief}`);
    }
  lines.push("");
  lines.push("## Procedural History");
  if (s.procedural_history.length === 0) lines.push("_None identified._");
  else
    for (const p of s.procedural_history) {
      const d = p.date_iso ? `**${p.date_iso}** — ` : "";
      lines.push(`- ${d}${p.event}`);
    }
  lines.push("");
  lines.push("## Key Documents");
  if (s.key_documents.length === 0) lines.push("_None identified._");
  else for (const k of s.key_documents) lines.push(`- **${k.name}** — ${k.description}`);
  lines.push("");
  if (s.open_questions.length > 0) {
    lines.push("## Open Questions / Gaps");
    for (const q of s.open_questions) lines.push(`- ${q}`);
  }
  return lines.join("\n").trim() + "\n";
}
