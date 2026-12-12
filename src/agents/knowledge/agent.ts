import type { AgentResult } from "../../types.ts";
import { OllamaUnavailableError } from "../../embeddings/ollama.ts";
import { retrieve, type RetrievedSection } from "./retrieve.ts";

/**
 * Week 8 — RAG knowledge agent.
 *   "What does DOM mean?" / "What columns are in california_sold?"
 *     1. retrieve the most relevant sections from the indexed documents
 *     2. return them, labeled with their sources, as the grounding context
 *
 * The handbook's last step (an LLM writing the answer from the context) is
 * done by OpenClaw's model: the idx_knowledge tool hands it these passages
 * with the instruction to answer only from them and cite the source. That
 * avoids a second LLM call. Called directly (route(), tests), this agent
 * returns the passages themselves, which already answer the question.
 */

export interface KnowledgeResult {
  question: string;
  sections: RetrievedSection[];
}

export function formatKnowledge(sections: RetrievedSection[]): string {
  const parts = sections.map((s, i) => {
    const where = s.heading === s.docTitle ? s.docTitle : s.heading;
    return `[${i + 1}] *${where}*\n${s.text}`;
  });
  const sources = [...new Set(sections.map((s) => `${s.docTitle}: ${s.source}`))];
  return [
    "📚 *From the IDX knowledge base*",
    "",
    parts.join("\n\n"),
    "",
    "_Sources:_",
    ...sources.map((s) => `• ${s}`),
  ].join("\n");
}

export async function knowledgeAgent(question: string): Promise<AgentResult<KnowledgeResult>> {
  const intent = "knowledge";
  try {
    const sections = await retrieve(question);
    if (sections.length === 0) {
      return {
        status: "not_ready",
        intent,
        response:
          "The knowledge base isn't indexed yet. Run `npm run index:knowledge` to index the glossary, schema reference and market summaries.",
      };
    }
    return {
      status: "success",
      intent,
      data: { question, sections },
      response: formatKnowledge(sections),
    };
  } catch (error) {
    console.error("Knowledge Agent Error:", error);
    if (error instanceof OllamaUnavailableError) {
      return { status: "not_ready", intent, response: error.message };
    }
    return {
      status: "error",
      intent,
      response: "Sorry, I couldn't search the knowledge base right now. Please try again.",
    };
  }
}
