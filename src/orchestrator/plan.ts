import { isEmailRequest } from "../agents/email/intent.ts";
import { isKnowledgeQuestion } from "../agents/knowledge/intent.ts";
import { isMarketQuestion } from "../agents/marketStats/parser.ts";
import { isRecommendationQuery } from "../agents/recommendation/intent.ts";
import { isSemanticQuery } from "../agents/semanticSearch/intent.ts";
import type { AgentIntent } from "../types.ts";

/**
 * Week 9 — plan which agents a message needs. Pure functions (no database).
 *
 *   "Find me affordable homes in Pasadena and tell me whether prices are rising."
 *     → [ { property_search, "Find me affordable homes in Pasadena" },
 *         { market_stats,    "tell me whether prices are rising." } ]
 *
 *   1. split the message into clauses at sentence breaks and at
 *      "and / also / plus / then" followed by a new request ("tell", "show", "what", …)
 *   2. classify each clause with the agents' own detectors
 *   3. clauses for the same agent are merged; a clause with no signal of its
 *      own ("Thanks!", "what about condos?") continues the clause before it
 *      (or, at the start, the clause after it)
 */

/** The agents the orchestrator can call ("mixed" is the orchestrator's own result). */
export type TaskIntent = Exclude<AgentIntent, "mixed" | "help">; // "help" is answered by the WhatsApp handler (Week 10)

export interface Task {
  intent: TaskIntent;
  text: string; // the part of the message this agent should answer
}

export const MAX_TASKS = 3;

// A new request starts after a sentence break, or after "and/also/plus/then"
// when the next word starts a request. "homes with a pool and a view" doesn't split.
const CLAUSE_BREAK =
  /(?<=[.?!;])\s+|,?\s+(?:and|also|plus|then)\s+(?=(?:also\s+)?(?:tell|show|find|give|let|what|what's|how|is|are|whether|search|list|explain|define|compare|any|email|e-mail|send|save)\b)/i;

export function splitClauses(message: string): string[] {
  return message
    .split(CLAUSE_BREAK)
    .map((c) => c.trim())
    .filter((c) => /[a-z0-9]/i.test(c));
}

// A clause that asks for listings: an action + a kind of home, or concrete criteria.
const SEARCH =
  /\b(find|show|search|looking for|look for|list|any|get me)\b.*\b(homes?|houses?|condos?|townho(?:mes?|uses?)|listings?|propert(?:y|ies)|places?)\b|\b\d+\s*[- ]?(?:bed|bd\b|br\b|bedroom)|\bunder \$?\d|\bfor sale\b/i;

/**
 * The agent for one clause, in the same priority order as the old router,
 * or null when the clause has no signal of its own.
 */
export function classify(clause: string): TaskIntent | null {
  if (isEmailRequest(clause)) return "email"; // Week 11, first: "email me the market report" is an email, not a market question
  if (isKnowledgeQuestion(clause)) return "knowledge"; // before market: "What does DOM mean?"
  if (isMarketQuestion(clause)) return "market_stats";
  if (isRecommendationQuery(clause)) return "recommendation";
  if (SEARCH.test(clause) && isSemanticQuery(clause)) return "semantic_search";
  if (SEARCH.test(clause)) return "property_search";
  return null;
}

export function planTasks(message: string): Task[] {
  const tasks: Task[] = [];
  let last: Task | undefined;
  let lead = ""; // clauses with no signal before the first request ("Hi! …")
  for (const clause of splitClauses(message)) {
    const intent = classify(clause);
    if (!intent) {
      // No signal: it continues the previous request ("…? What about condos?").
      if (last) last.text += ` ${clause}`;
      else lead += `${clause} `;
      continue;
    }
    const same = tasks.find((t) => t.intent === intent);
    if (same) {
      same.text += ` ${clause}`;
      last = same;
    } else {
      tasks.push((last = { intent, text: lead + clause }));
      lead = "";
    }
  }

  // One request (or none recognized): classify the whole message, like the old router did.
  if (tasks.length <= 1) {
    const whole = classify(message) ?? (isSemanticQuery(message) ? "semantic_search" : "property_search");
    return [{ intent: whole, text: message }];
  }
  return tasks.slice(0, MAX_TASKS);
}
