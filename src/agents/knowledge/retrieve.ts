import { embedDims, embedModel, embedQuery } from "../../embeddings/client.ts";
import { cosine } from "../../embeddings/vectorMath.ts";
import { loadKnowledgeIndex, type StoredChunk } from "./store.ts";

/**
 * Week 8 — retrieval: question → the most relevant knowledge sections.
 *
 *   1. embed the question (one embedding call, "question answering" task)
 *   2. cosine similarity against every stored chunk
 *   3. small keyword boost when the question names the chunk's topic or an
 *      exact term it's about (DOM, california_sold, LM_Int2_3): embeddings are
 *      good at meaning but weak at rare identifiers
 *   4. group chunks by section and return the top `topK` sections, so a
 *      question like "what columns are in california_sold?" gets the whole
 *      table, not one 600-character slice of it
 */

export const TOP_K = 4;
export const MAX_CONTEXT_CHARS = 9000; // total text handed to the model

export interface RetrievedSection {
  docTitle: string;
  source: string;
  heading: string;
  text: string;
  score: number;
}

/**
 * Exact terms worth matching literally: snake_case or mixed-case identifiers
 * (california_sold, L_SystemPrice, DaysOnMarket) and acronyms (DOM, HOA, APN).
 */
export function exactTerms(question: string): string[] {
  const matches =
    question.match(/\b[A-Za-z]+_[A-Za-z0-9_]+\b|\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z]{2,6}s?\b/g) ?? [];
  return [...new Set(matches.map((t) => t.replace(/(?<=[A-Z])s$/, "")))]; // "HOAs" → "HOA"
}

/**
 * Extra score for exact matches embeddings can miss:
 *   +0.15 if the chunk's topic (its last heading, e.g. "List-to-Close Ratio") is in the question
 *   +0.15 per exact term in the chunk's heading, +0.05 if only in its text
 * capped at +0.3, so a match lifts a chunk but can't beat a much better meaning match.
 */
export function keywordBoost(question: string, chunk: Pick<StoredChunk, "heading" | "chunkText">): number {
  let boost = 0;
  const topic = chunk.heading.split(" › ").pop()!.replace(/\(.*?\)/g, "").trim().toLowerCase();
  if (topic.length >= 4 && question.toLowerCase().includes(topic)) boost += 0.15;

  for (const term of exactTerms(question)) {
    // Acronyms must match as whole words with the same case ("DOM", not "domain").
    const re = new RegExp(`\\b${term}\\b`, /^[A-Z]+$/.test(term) ? "" : "i");
    if (re.test(chunk.heading)) boost += 0.15;
    else if (re.test(chunk.chunkText)) boost += 0.05;
  }
  return Math.min(boost, 0.3);
}

export async function retrieve(question: string, topK = TOP_K): Promise<RetrievedSection[]> {
  const index = await loadKnowledgeIndex(embedModel(), embedDims());
  if (index.chunks.length === 0) return [];

  const q = await embedQuery(question, "question");
  const scored = index.chunks.map((chunk, i) => ({
    chunk,
    score: cosine(q, index.vectors[i]!) + keywordBoost(question, chunk),
  }));
  scored.sort((a, b) => b.score - a.score);

  // Best chunk per section; a section's score is its best chunk's score.
  const sections: RetrievedSection[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const { chunk, score } of scored) {
    const key = `${chunk.docId}|${chunk.sectionText}`; // chunks of one section share its text
    if (seen.has(key)) continue;
    seen.add(key);
    if (total + chunk.sectionText.length > MAX_CONTEXT_CHARS && sections.length > 0) continue;
    total += chunk.sectionText.length;
    sections.push({
      docTitle: chunk.docTitle,
      source: chunk.source,
      heading: chunk.heading,
      text: chunk.sectionText,
      score: Math.round(score * 1000) / 1000,
    });
    if (sections.length === topK) break;
  }
  return sections;
}
