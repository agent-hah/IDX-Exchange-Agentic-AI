import { clearSession } from "../memory/session.ts";
import { orchestrate } from "../orchestrator/orchestrate.ts";
import type { AgentResult } from "../types.ts";
import { fitForWhatsApp, formatForWhatsApp } from "./format.ts";

/**
 * Week 10 — the WhatsApp message handler (the handbook's onWhatsAppMessage).
 *
 *   WhatsApp → OpenClaw channel → onWhatsAppMessage() → orchestrate() → agents
 *            → MySQL / embeddings → formatForWhatsApp() → WhatsApp
 *
 * OpenClaw owns the channel itself: the WhatsApp connection, the typing
 * indicator while a turn runs (typingMode), and splitting long messages
 * (textChunkLimit). This layer adds what's specific to this assistant: a help
 * menu, "start over", WhatsApp-safe formatting, a length cap, and a friendly
 * reply instead of an exception.
 */

export const HELP_TEXT = [
  "👋 *Hi! I'm the IDX Exchange home assistant.* I can help with:",
  "",
  "🏠 *Listings*: \"3-bedroom homes in Irvine under $1.5M\"",
  "🔎 *Describe a home*: \"charming craftsman with mountain views\"",
  "🏡 *Similar homes*: \"more like #2\" after a search",
  "📈 *Market stats*: \"Is now a good time to buy in San Diego?\"",
  "📚 *Real estate terms*: \"What does DOM mean?\"",
  "📧 *Email*: \"Email me the weekly market report for Irvine\" (you approve before it's sent)",
  "",
  "You can ask for two things at once, e.g. \"Find homes in Pasadena and tell me whether prices are rising\". Send *start over* to clear your search.",
].join("\n");

export const ERROR_TEXT = "Sorry, I hit an issue. Please try again.";

const HELP = /^\s*(?:hi|hello|hey|help|menu|start|\?|what can you do\??)[!.\s]*$/i;
const START_OVER = /^\s*(?:start over|new search|reset(?: search)?|clear(?: search)?)[!.\s]*$/i;

export type Orchestrator = (message: string, userId: string) => Promise<AgentResult>;

/** Full result (status, intent, data) with a WhatsApp-ready response. Used by the OpenClaw tool. */
export async function handleWhatsAppMessage(
  message: string,
  userId: string,
  run: Orchestrator = orchestrate,
): Promise<AgentResult> {
  const text = message.trim();
  if (!text || HELP.test(text)) {
    return { status: "success", intent: "help", response: HELP_TEXT };
  }
  if (START_OVER.test(text)) {
    clearSession(userId);
    return {
      status: "needs_input",
      intent: "property_search",
      response: "🧹 Starting fresh. What city are you looking to buy in?",
    };
  }
  try {
    const result = await run(text, userId);
    return { ...result, response: fitForWhatsApp(formatForWhatsApp(result.response || "No results found.")) };
  } catch (err) {
    console.error("Orchestration error:", err);
    return { status: "error", intent: "mixed", response: ERROR_TEXT };
  }
}

/** The handbook's signature: message in, WhatsApp text out. */
export async function onWhatsAppMessage(message: string, userId: string, run: Orchestrator = orchestrate): Promise<string> {
  return (await handleWhatsAppMessage(message, userId, run)).response;
}
