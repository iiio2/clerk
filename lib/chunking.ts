export type ChunkInput = {
  pageNum: number;
  text: string;
};

export type Chunk = {
  ord: number;
  pageStart: number;
  pageEnd: number;
  text: string;
  tokens: number;
  charStart: number;
  charEnd: number;
};

const TARGET_TOKENS = 600;
const OVERLAP_TOKENS = 100;

export function approxTokenCount(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4));
}

/**
 * Page-aware sliding-window chunker.
 * Builds a single text buffer from page contents, then walks it emitting
 * chunks of ~TARGET_TOKENS, snapping ends to sentence boundaries when possible.
 * Each chunk records the page range it spans (for citations like "p.3-4").
 */
export function chunkDocument(pages: ChunkInput[]): Chunk[] {
  if (pages.length === 0) return [];

  const pageBoundaries: Array<{ pageNum: number; charStart: number; charEnd: number }> = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const p of pages) {
    const text = p.text.trim();
    if (!text) {
      pageBoundaries.push({ pageNum: p.pageNum, charStart: cursor, charEnd: cursor });
      continue;
    }
    const segment = parts.length === 0 ? text : "\n\n" + text;
    parts.push(segment);
    const start = parts.length === 1 ? 0 : cursor + 2;
    pageBoundaries.push({
      pageNum: p.pageNum,
      charStart: start,
      charEnd: start + text.length,
    });
    cursor = start + text.length;
  }
  const full = parts.join("");
  if (full.length === 0) return [];

  const targetChars = TARGET_TOKENS * 4;
  const overlapChars = OVERLAP_TOKENS * 4;
  const chunks: Chunk[] = [];
  let ord = 0;
  let i = 0;
  while (i < full.length) {
    let end = Math.min(i + targetChars, full.length);
    if (end < full.length) {
      const window = full.slice(i, end);
      const boundary = findSentenceBoundary(window);
      if (boundary > targetChars * 0.5) end = i + boundary;
    }
    const text = full.slice(i, end).trim();
    if (text) {
      const { pageStart, pageEnd } = pagesForRange(i, end, pageBoundaries);
      chunks.push({
        ord,
        pageStart,
        pageEnd,
        text,
        tokens: approxTokenCount(text),
        charStart: i,
        charEnd: end,
      });
      ord += 1;
    }
    if (end >= full.length) break;
    i = Math.max(end - overlapChars, i + 1);
  }
  return chunks;
}

function findSentenceBoundary(s: string): number {
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i];
    if (c === "." || c === "!" || c === "?" || c === "\n") {
      return i + 1;
    }
  }
  return s.length;
}

function pagesForRange(
  start: number,
  end: number,
  boundaries: Array<{ pageNum: number; charStart: number; charEnd: number }>,
): { pageStart: number; pageEnd: number } {
  let pageStart = boundaries[0]?.pageNum ?? 1;
  let pageEnd = pageStart;
  for (const b of boundaries) {
    if (b.charEnd <= start) continue;
    if (b.charStart >= end) break;
    if (pageStart === boundaries[0]?.pageNum && start >= b.charStart) {
      pageStart = b.pageNum;
    }
    pageEnd = b.pageNum;
  }
  return { pageStart, pageEnd };
}
