export const EMBEDDING_DIM = 1024;
export const EMBEDDING_MODEL = "voyage-3";

const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";
const BATCH_SIZE = 128;

type InputType = "document" | "query";

async function callVoyage(
  texts: string[],
  inputType: InputType,
): Promise<number[][]> {
  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("missing_env_VOYAGE_API_KEY");
  const res = await fetch(VOYAGE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: texts,
      input_type: inputType,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`voyage_${res.status}: ${detail.slice(0, 200)}`);
  }
  const json = (await res.json()) as { data: Array<{ embedding: number[] }> };
  return json.data.map((d) => d.embedding);
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const slice = texts.slice(i, i + BATCH_SIZE);
    const vecs = await callVoyage(slice, "document");
    out.push(...vecs);
  }
  return out;
}

export async function embedQuery(query: string): Promise<number[]> {
  const [vec] = await callVoyage([query], "query");
  return vec;
}

/**
 * libsql's `vector32()` accepts a JSON-encoded array of numbers. We use
 * the textual form everywhere because the libsql client's `args` types
 * accept strings cleanly.
 */
export function vectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
