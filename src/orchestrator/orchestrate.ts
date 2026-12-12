import { emailAgent } from "../agents/email/agent.ts";
import { knowledgeAgent } from "../agents/knowledge/agent.ts";
import { marketStatsAgent } from "../agents/marketStats/agent.ts";
import { extractCity as marketCity } from "../agents/marketStats/parser.ts";
import { propertySearchAgent } from "../agents/propertySearch/agent.ts";
import { extractCity as searchCity } from "../agents/propertySearch/parser.ts";
import { recommendationAgent } from "../agents/recommendation/agent.ts";
import { semanticSearchAgent } from "../agents/semanticSearch/agent.ts";
import type { AgentResult, AgentStatus } from "../types.ts";
import { planTasks, type Task, type TaskIntent } from "./plan.ts";

/**
 * Week 9 — the orchestrator: one entry point for every message.
 *
 *   orchestrate("Find me affordable homes in Pasadena and tell me whether prices are rising", user)
 *     1. planTasks() → property search + market stats
 *     2. run both agents in parallel (Promise.allSettled), sharing the city
 *        the message names, so "tell me whether prices are rising" knows it's Pasadena
 *     3. merge their replies into one AgentResult (intent "mixed")
 * A message that needs one agent gets that agent's result unchanged.
 */

/** Every agent behind one signature: (text, userId, { city }) → AgentResult. */
export type AgentFn = (text: string, userId: string, shared: { city?: string }) => Promise<AgentResult>;

export const AGENTS: Record<TaskIntent, AgentFn> = {
  property_search: (text, userId, { city }) => propertySearchAgent(text, userId, city ? { city } : {}),
  market_stats: (text, userId, { city }) => marketStatsAgent(text, userId, city ? { city } : {}),
  semantic_search: (text, userId, { city }) => semanticSearchAgent(text, userId, city ? { city } : {}),
  recommendation: (text, userId) => recommendationAgent(text, userId),
  knowledge: (text) => knowledgeAgent(text),
  email: (text, userId, { city }) => emailAgent(text, userId, city ? { city } : {}), // drafts only (Week 11)
};

const LABELS: Record<TaskIntent, string> = {
  property_search: "🏠 *Listings*",
  market_stats: "📈 *Market*",
  semantic_search: "🔎 *Listings that match the description*",
  recommendation: "🏡 *Similar listings*",
  knowledge: "📚 *Definitions*",
  email: "📧 *Email*",
};

export interface OrchestratedPart {
  intent: TaskIntent;
  text: string; // the part of the message this agent answered
  status: AgentStatus;
  response: string;
  data?: unknown;
}

export interface OrchestratedData {
  parts: OrchestratedPart[];
}

/** The city a piece of text names, if any (either parser can find it). */
export function cityIn(text: string): string | undefined {
  return marketCity(text) ?? searchCity(text) ?? undefined;
}

/**
 * One status for the whole reply: a waiting email draft comes first (so the model
 * shows the preview and waits for approval), then any answer counts as success;
 * all-failed is an error.
 */
export function combinedStatus(statuses: AgentStatus[]): AgentStatus {
  if (statuses.includes("pending_approval")) return "pending_approval";
  if (statuses.includes("success")) return "success";
  if (statuses.includes("needs_input")) return "needs_input";
  if (statuses.every((s) => s === "error")) return "error";
  return statuses.find((s) => s !== "error") ?? "error";
}

export function combineResults(parts: OrchestratedPart[]): AgentResult<OrchestratedData> {
  return {
    status: combinedStatus(parts.map((p) => p.status)),
    intent: "mixed",
    response: parts.map((p) => `${LABELS[p.intent]}\n${p.response}`).join("\n\n━━━━━━━━━━\n\n"),
    data: { parts },
  };
}

export async function orchestrate(
  message: string,
  userId: string,
  agents: Record<TaskIntent, AgentFn> = AGENTS,
): Promise<AgentResult> {
  const tasks = planTasks(message);
  if (tasks.length === 1) {
    const [task] = tasks as [Task];
    return agents[task.intent](task.text, userId, {});
  }

  // The city named in the message applies to every part that doesn't name its own:
  // "Find homes in Pasadena and tell me whether prices are rising" → market stats for Pasadena.
  const city = cityIn(message);
  const settled = await Promise.allSettled(
    tasks.map((t) => {
      const shared = city && !cityIn(t.text) ? { city } : {};
      return agents[t.intent](t.text, userId, shared);
    }),
  );

  const parts: OrchestratedPart[] = settled.map((s, i) => {
    const task = tasks[i]!;
    if (s.status === "fulfilled") {
      return { intent: task.intent, text: task.text, status: s.value.status, response: s.value.response, data: s.value.data };
    }
    console.error(`Orchestrator: ${task.intent} failed:`, s.reason);
    return { intent: task.intent, text: task.text, status: "error", response: "Sorry, this part couldn't be answered right now." };
  });
  return combineResults(parts);
}
