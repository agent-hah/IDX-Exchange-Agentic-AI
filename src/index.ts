import { marketStatsAgent } from "./agents/marketStats/agent.ts";
import { isMarketQuestion } from "./agents/marketStats/parser.ts";
import { propertySearchAgent } from "./agents/propertySearch/agent.ts";
import { semanticSearchAgent } from "./agents/semanticSearch/agent.ts";
import { isSemanticQuery } from "./agents/semanticSearch/intent.ts";
import { recommendationAgent } from "./agents/recommendation/agent.ts";
import { isRecommendationQuery } from "./agents/recommendation/intent.ts";
import { knowledgeAgent } from "./agents/knowledge/agent.ts";
import { isKnowledgeQuestion } from "./agents/knowledge/intent.ts";
import type { AgentResult } from "./types.ts";

/**
 * Temporary keyword router. Step 2 (the OpenClaw tool plugin) replaces this:
 * OpenClaw's LLM will choose the agent instead of these heuristics.
 */
export async function route(
  text: string,
  userId: string,
): Promise<AgentResult> {
  // Before market stats: "What does DOM mean?" mentions a market word but asks for a definition.
  if (isKnowledgeQuestion(text)) return knowledgeAgent(text); // Week 8
  if (isMarketQuestion(text)) return marketStatsAgent(text, userId); // Week 5
  if (isRecommendationQuery(text)) return recommendationAgent(text, userId); // Week 7
  if (isSemanticQuery(text)) return semanticSearchAgent(text, userId); // Week 6
  return propertySearchAgent(text, userId); // Weeks 2–4
}

/** Back-compat entry point used by the tests: { message | text, userId | from }. */
export async function handleOpenClawPayload(payload: {
  message?: string;
  text?: string;
  userId?: string;
  from?: string;
}): Promise<AgentResult | { response: string }> {
  try {
    const text = payload.message || payload.text || "";
    const userId = payload.userId || payload.from || "local_dev_user";
    return await route(text, userId);
  } catch (error) {
    console.error("Error handling payload:", error);
    return { response: "An error occurred while processing your request." };
  }
}
