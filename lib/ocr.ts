import fs from "node:fs/promises";

import { Output, generateText } from "ai";
import { z } from "zod";

import { MODEL_FAST_ID, MODEL_SMART_ID, claudeFast, claudeSmart } from "@/lib/anthropic";
import { pagePngPath, writeBufferAtomic } from "@/lib/storage";

export type RasterizedPage = {
  pageNum: number;
  pngPath: string;
};

const OCR_PROMPT = `You are an OCR engine for legal documents.

Extract ALL visible text on the page, in reading order. Include:
- Body text, headers, footers, page numbers
- Captions, captions in margins, stamps, seals, signature blocks
- Handwritten notes, sticky notes, marginalia, annotations
- Tables (render as readable text with column separators)
- Footnotes (place inline where they appear, prefixed with [fn] )

Rules:
- Preserve original line breaks and paragraph structure.
- If any region is unreadable, output exactly [illegible] (one token, no punctuation).
- Do NOT summarise, paraphrase, or omit content.
- Do NOT add commentary. Output ONLY the extracted text.`;

export async function rasterizePdf(
  docId: string,
  pdfPath: string,
): Promise<RasterizedPage[]> {
  const { pdf } = await import("pdf-to-img");
  const doc = await pdf(pdfPath, { scale: 2 });
  const pages: RasterizedPage[] = [];
  let pageNum = 0;
  for await (const buf of doc) {
    pageNum += 1;
    const outPath = pagePngPath(docId, pageNum);
    await writeBufferAtomic(outPath, buf);
    pages.push({ pageNum, pngPath: outPath });
  }
  return pages;
}

export async function rasterizeImage(
  docId: string,
  imgPath: string,
): Promise<RasterizedPage[]> {
  const buf = await fs.readFile(imgPath);
  const outPath = pagePngPath(docId, 1);
  await writeBufferAtomic(outPath, buf);
  return [{ pageNum: 1, pngPath: outPath }];
}

export type OcrResult = {
  text: string;
  model: string;
  confidence: number;
};

export async function ocrPageWithClaude(pngPath: string): Promise<OcrResult> {
  const imageBuf = await fs.readFile(pngPath);
  const { text } = await generateText({
    model: claudeFast,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", image: imageBuf, mediaType: "image/png" },
          { type: "text", text: OCR_PROMPT },
        ],
      },
    ],
  });
  return {
    text,
    model: MODEL_FAST_ID,
    confidence: computeConfidence(text),
  };
}

function computeConfidence(text: string): number {
  if (!text || text.length === 0) return 0;
  const illegibleHits = (text.match(/\[illegible\]/g) ?? []).length;
  const illegibleChars = illegibleHits * "[illegible]".length;
  return Math.max(0, 1 - illegibleChars / text.length);
}

export const ExtractedFieldsSchema = z.object({
  doc_type: z
    .string()
    .describe("Type of document: complaint, motion, deed, contract, notice, etc."),
  parties: z.array(
    z.object({
      name: z.string(),
      role: z
        .string()
        .describe("plaintiff, defendant, petitioner, respondent, grantor, grantee, etc."),
    }),
  ),
  dates: z.array(
    z.object({
      date_iso: z.string().describe("ISO-8601 date if extractable, else best guess"),
      description: z.string(),
    }),
  ),
  claims: z.array(z.string()).describe("Causes of action, allegations, or claims raised"),
  docket_number: z.string().nullable(),
  court: z.string().nullable(),
  jurisdiction: z.string().nullable(),
  key_terms: z.array(z.string()).describe("Salient legal terms, defined terms, etc."),
  summary_one_line: z.string().max(280),
});

export type ExtractedFields = z.infer<typeof ExtractedFieldsSchema>;

const EXTRACT_PROMPT = `You are reading the OCR'd text of a legal document.
Extract a STRUCTURED summary of the document into the provided schema.

Rules:
- Only include facts present in the text. Do not invent.
- For missing fields, return null or empty arrays.
- Roles should be lowercased single words where possible.
- For dates, prefer ISO-8601 (YYYY-MM-DD) when the date is fully known.`;

export async function extractDocFields(allPageText: string): Promise<{
  fields: ExtractedFields;
  model: string;
}> {
  const { output } = await generateText({
    model: claudeSmart,
    output: Output.object({ schema: ExtractedFieldsSchema }),
    system: EXTRACT_PROMPT,
    prompt: allPageText,
    temperature: 0.1,
  });
  return { fields: output, model: MODEL_SMART_ID };
}
