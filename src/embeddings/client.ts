import { config } from "../config.ts";
import { DailyQuotaError, geminiEmbedRaw } from "./gemini.ts";
import { ollamaEmbedRaw } from "./ollama.ts";
import { normalize } from "./vectorMath.ts";

/**
 * The one embedding API the rest of the code uses, whichever provider is set:
 *
 *   EMBED_PROVIDER=gemini   Gemini API (gemini-embedding-2): free tier ~1,000 embeddings/day
 *   EMBED_PROVIDER=ollama   EmbeddingGemma 2 running locally in Ollama: no quota
 *
 * Vectors from different models live in different spaces and can't be compared,
 * so every stored vector records its model and dims, and search only loads the
 * vectors of the current model. Switching providers means re-embedding (both
 * sets can be kept side by side; the .env decides which one is used).
 *
 * Model, dims and provider are read on every call, not once at import, so a
 * .env loaded later (as the OpenClaw plugin does) still takes effect.
 */

export { DailyQuotaError };

export type EmbedKind = "query" | "question" | "document";

export interface EmbedInput {
  text: string;
  title?: string;
}

export const embedProvider = () => config.embeddings.provider;
export const embedModel = () => config.embeddings.model;
export const embedDims = () => config.embeddings.dims;

/** Rough token estimate (~4 chars per token for English). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4) + 4;

/** Largest batch one request should carry. */
export const maxBatch = () => (embedProvider() === "ollama" ? 64 : 100);

/**
 * gemini-embedding-2 and EmbeddingGemma both take the task as a text prefix
 * (gemini-embedding-001 uses a taskType parameter instead, set in gemini.ts):
 *   documents: "title: <title or none> | text: <content>"
 *   searches:  "task: search result | query: <content>"
 *   questions: "task: question answering | query: <content>"   (Week 8 RAG)
 */
export function usesTaskPrefixes(model: string): boolean {
  return model.startsWith("gemini-embedding-2") || model.startsWith("embeddinggemma");
}

export function formatInput(text: string, kind: EmbedKind, title?: string, model = embedModel()): string {
  if (!usesTaskPrefixes(model)) return text;
  if (kind === "query") return `task: search result | query: ${text}`;
  if (kind === "question") return `task: question answering | query: ${text}`;
  return `title: ${title?.trim() || "none"} | text: ${text}`;
}

/**
 * Embed up to maxBatch() texts. Returns L2-normalized vectors of length
 * embedDims(), in input order, plus the token count the provider reports.
 */
export async function embedBatch(
  inputs: EmbedInput[],
  kind: EmbedKind,
): Promise<{ vectors: Float32Array[]; tokens: number }> {
  if (inputs.length === 0) return { vectors: [], tokens: 0 };
  if (inputs.length > maxBatch()) throw new Error(`embedBatch: max ${maxBatch()} inputs per call`);
  const { provider, model, dims, ollamaUrl } = config.embeddings;
  const texts = inputs.map((i) => formatInput(i.text, kind, i.title, model));

  const { values, tokens } =
    provider === "ollama"
      ? await ollamaEmbedRaw(texts, model, ollamaUrl)
      : await geminiEmbedRaw(texts, kind, model, dims);

  if (values.length !== inputs.length) {
    throw new Error(`${provider} returned ${values.length} embeddings for ${inputs.length} inputs`);
  }
  // Both models are Matryoshka-trained: truncating to `dims` and re-normalizing is valid.
  const vectors = values.map((v) => normalize(v.slice(0, dims)));
  if (vectors.some((v) => v.length !== dims)) {
    throw new Error(`Expected ${dims}-dim embeddings from ${model}, got ${vectors[0]?.length}`);
  }
  return { vectors, tokens };
}

/** Embed a single search query ("question" for RAG questions). */
export async function embedQuery(text: string, kind: "query" | "question" = "query"): Promise<Float32Array> {
  const { vectors } = await embedBatch([{ text }], kind);
  return vectors[0]!;
}
