/**
 * The one shape every agent returns. The router (and later the OpenClaw
 * plugin and the Week 9 orchestrator) can rely on it without knowing which
 * agent answered.
 */

export type AgentIntent =
  | "property_search"
  | "market_stats"
  | "semantic_search"
  | "recommendation"
  | "knowledge"
  | "email" // Week 11: email drafts (never sent without approval)
  | "mixed" // Week 9: the orchestrator combined several agents' replies
  | "help"; // Week 10: the WhatsApp help menu

export type AgentStatus =
  | "success" // answered with data
  | "needs_input" // asked the user a follow-up question
  | "empty" // query ran, nothing matched
  | "not_ready" // a prerequisite is missing (e.g. no embeddings yet)
  | "pending_approval" // Week 11: an email draft is waiting for the user's approval
  | "error";

export interface AgentResult<D = unknown> {
  status: AgentStatus;
  intent: AgentIntent;
  /** Ready-to-send text (WhatsApp formatting). */
  response: string;
  /** Structured payload for other agents/orchestration. */
  data?: D;
}
