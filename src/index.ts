import { orchestrate } from "./orchestrator/orchestrate.ts";
import type { AgentResult } from "./types.ts";

/**
 * Entry point for scripts and tests: every message goes through the Week 9
 * orchestrator, which picks the agent (or several, in parallel) and merges
 * their replies. In OpenClaw the same orchestrator is the idx_assistant tool.
 */
export async function route(text: string, userId: string): Promise<AgentResult> {
  return orchestrate(text, userId);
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
