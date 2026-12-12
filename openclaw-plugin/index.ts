/**
 * OpenClaw tool plugin: exposes the IDX agents as tools OpenClaw's model can call.
 *
 *   openclaw plugins install --link ./openclaw-plugin
 *
 * OpenClaw's model decides which tool fits a message (this replaces the
 * keyword router in src/index.ts) and fills in structured fields it
 * understood; those override the agents' regex parsers. Each conversation
 * gets its own session state, keyed by OpenClaw's session key.
 *
 * Tools are "direct-only" so the model always sees them, even when OpenClaw's
 * Code Mode would otherwise hide plugin tools behind a searchable catalog.
 *
 * The entry is a plain object with register(api), so it needs no runtime
 * import from the OpenClaw SDK, and OpenClaw loads this TypeScript directly
 * (no build step) for linked local installs.
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { config, envFilePath, loadEnvFile } from "../src/config.ts";
import { marketStatsAgent } from "../src/agents/marketStats/agent.ts";
import type { MarketFilters } from "../src/agents/marketStats/queries.ts";
import { propertySearchAgent } from "../src/agents/propertySearch/agent.ts";
import type { PropertyFilters } from "../src/agents/propertySearch/parser.ts";
import { semanticSearchAgent } from "../src/agents/semanticSearch/agent.ts";
import type { HardFilters } from "../src/agents/semanticSearch/search.ts";
import { recommendationAgent } from "../src/agents/recommendation/agent.ts";
import { knowledgeAgent } from "../src/agents/knowledge/agent.ts";
import { handleWhatsAppMessage } from "../src/whatsapp/handler.ts";
import { formatForWhatsApp, forOpenClawMarkdown } from "../src/whatsapp/format.ts";
import { clearSession } from "../src/memory/session.ts";
import { defaultEmailDeps, emailAgent, type EmailDeps, type EmailHints } from "../src/agents/email/agent.ts";
import { APPROVAL_PROMPT_MS, recordDecision, requestApproval } from "../src/agents/email/approval.ts";
import { checkSendable } from "../src/agents/email/guard.ts";
import { CANCEL_DRAFT, SEND_DRAFT } from "../src/agents/email/intent.ts";
import { discardDraft, sendApprovedEmail } from "../src/agents/email/send.ts";
import { describeTransport, getTransport, type EmailTransport } from "../src/agents/email/transport.ts";
import type { AgentResult } from "../src/types.ts";
import type { EmailDraft } from "../src/agents/email/types.ts";

// ---------------------------------------------------------------------------
// Minimal local types for the parts of the OpenClaw plugin API we use
// (see openclaw/src/plugins/tool-types.ts for the full definitions).
// ---------------------------------------------------------------------------
interface ToolContext {
  sessionKey?: string;
  sessionId?: string;
  requesterSenderId?: string;
  nativeChannelId?: string;
}
interface ToolResult {
  content: { type: "text"; text: string }[];
  details?: unknown;
}
interface AgentTool {
  name: string;
  label?: string;
  description: string;
  parameters: JsonSchema;
  /**
   * "direct-only" keeps the tool in the model's tool list even when Code Mode /
   * Tool Search is active. Without it the tool sits in a searchable catalog,
   * and smaller models answer from memory instead of finding it.
   */
  catalogMode?: "direct-only";
  execute: (
    toolCallId: string,
    params: any,
    signal?: AbortSignal,
  ) => Promise<ToolResult>;
}
interface PluginApi {
  /** Original entry file (OpenClaw may run a copy from a temp folder). */
  source?: string;
  rootDir?: string;
  pluginConfig?: Record<string, unknown>;
  registerTool: (
    factory: (ctx: ToolContext) => AgentTool,
    opts: { name: string },
  ) => void;
  /** Lifecycle hooks (openclaw/src/plugins/hook-types.ts). Used by Week 11 email. */
  on?: {
    (hookName: "before_tool_call", handler: (event: ToolCallEvent, ctx: ToolContext) => unknown): void;
    (hookName: "before_prompt_build", handler: (event: PromptBuildEvent, ctx: ToolContext) => unknown): void;
  };
}
/** The parts of OpenClaw's before_prompt_build event we use. */
interface PromptBuildEvent {
  prompt: string;
  /** The user's current message as sent (absent on older harnesses). */
  currentUserMessage?: string;
}
/** The parts of OpenClaw's before_tool_call event we use. */
interface ToolCallEvent {
  toolName: string;
  params: Record<string, unknown>;
  runId?: string;
  toolCallId?: string;
}
type JsonSchema = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
const PROPERTY_TYPES = [
  "SingleFamilyResidence",
  "Condominium",
  "Townhouse",
] as const;

const str = (description: string): JsonSchema => ({
  type: "string",
  description,
});
const int = (description: string, minimum = 0): JsonSchema => ({
  type: "integer",
  minimum,
  description,
});
const propertyType: JsonSchema = {
  type: "string",
  enum: [...PROPERTY_TYPES],
  description:
    "Property type, only if the user named one: SingleFamilyResidence (houses), Condominium (condos) or Townhouse (townhomes).",
};
const propertyTypes: JsonSchema = {
  type: "array",
  items: { type: "string", enum: [...PROPERTY_TYPES] },
  minItems: 1,
  uniqueItems: true,
  description:
    'Property types the user asked for; include every one they named (e.g. condos AND townhomes → ["Condominium", "Townhouse"]). ' +
    "SingleFamilyResidence = houses. Omit if the user didn't specify a type.",
};
const ONLY_IF_STATED =
  " Only set this if the user stated it; never guess or fill in a default.";

/**
 * One isolated search session per OpenClaw conversation. OpenClaw's sessionId
 * is regenerated on /new and /reset, so a fresh chat starts with no remembered
 * budget or filters; sessionKey stays the same for a WhatsApp chat across /new.
 */
export function sessionIdFor(ctx: ToolContext): string {
  return `openclaw:${ctx.sessionId ?? ctx.sessionKey ?? ctx.requesterSenderId ?? ctx.nativeChannelId ?? "default"}`;
}

const GUIDANCE: Record<AgentResult["status"], string> = {
  success:
    "The user has NOT seen this text yet. Your reply must contain the full text below, copied exactly: every listing card, emoji label, number and line break. " +
    "You may add one short sentence before or after it. Do not summarize, shorten or reformat it, and do not add listings, prices or statistics that are not in it.",
  needs_input:
    "The search needs more information. Ask the user this follow-up question, then call the same tool again with their answer.",
  empty:
    "Nothing matched. Tell the user, and suggest loosening the criteria as described. Do not make up listings.",
  not_ready: "This feature is not set up yet. Tell the user what is missing.",
  pending_approval:
    "An email DRAFT was created. Nothing has been sent. The user has NOT seen it yet: your reply must contain the full preview below, copied exactly. " +
    "Then wait. Call idx_email_send only after the user explicitly says to send it in a later message; sending also needs their approval in OpenClaw's prompt.",
  error:
    "The MLS database could not be queried (MySQL offline or misconfigured). Tell the user the data is temporarily unavailable. Do not answer from general knowledge.",
};

/** Knowledge answers are grounded differently: passages to answer from, not data to relay. */
const KNOWLEDGE_GUIDANCE: Partial<Record<AgentResult["status"], string>> = {
  success:
    "These are passages retrieved from the IDX knowledge base. Answer the user's question using ONLY these passages, in your own words and briefly, " +
    "then add a short 'Source:' line naming the document(s) you used. If the passages don't answer the question, say the knowledge base doesn't cover it. " +
    "Do not answer from general knowledge.",
  error:
    "The knowledge base could not be searched (MySQL offline or the embedding service unavailable). Tell the user it's temporarily unavailable. Do not answer from general knowledge.",
};

/** Week 9: an orchestrated reply combines several agents' answers, each under its own heading. */
const MIXED_GUIDANCE: Partial<Record<AgentResult["status"], string>> = {
  success:
    "This reply combines answers from several IDX agents, one section per part of the user's message. The user has NOT seen it yet: your reply must contain every section in full, copied exactly with its cards and emoji labels " +
    "without adding listings, prices or statistics that aren't in it. If a section asks a follow-up question, ask it. If a section says it couldn't be answered, " +
    "tell the user that part is temporarily unavailable. Definition sections: answer only from their passages and name the source.",
  needs_input:
    "Part of the user's request needs more information. Ask the follow-up question(s) shown and call idx_assistant again with the user's answer. " +
    "If a section says it couldn't be answered or hit an issue, tell the user that part is temporarily unavailable.",
  pending_approval:
    "This reply combines several IDX agents' answers, and one section is an email DRAFT. NOTHING HAS BEEN SENT. The user has NOT seen any of it yet: " +
    "your reply must contain every section in full, copied exactly. Call idx_email_send only after the user explicitly says to send the draft in a later message. " +
    "Never say the email was sent.",
};

/** Week 11: email results. The model must never claim an email was sent unless the send tool says so. */
const EMAIL_GUIDANCE: Partial<Record<AgentResult["status"], string>> = {
  pending_approval:
    "An email DRAFT is waiting for the user. NOTHING HAS BEEN SENT. The user has NOT seen this text yet: your reply must contain the full text below, copied exactly. " +
    "Do not call idx_email_send now. Call it (with the draftId from this result) only after the user explicitly tells you to send it in a later message; " +
    "OpenClaw will then ask them to approve. If they want changes, draft a new email with idx_email_draft. Never say the email was sent.",
  success: "Tell the user exactly this (copy it). Do not add anything about other emails.",
  needs_input: "Ask the user this question, then call idx_email_draft again with their answer.",
  empty: "Tell the user this. Nothing was sent.",
  error: "The email was NOT sent. Tell the user the reason below, plainly. Do not retry unless the user asks, and never say it was sent.",
};

/** "send it" reached the email agent (e.g. through idx_assistant): go straight to the gated send tool. */
function sendRequestedGuidance(r: AgentResult): string | undefined {
  const d = r.data as { action?: string; draftId?: string } | undefined;
  if (r.intent !== "email" || d?.action !== "send_requested" || !d.draftId) return undefined;
  return (
    `The user asked to send email draft ${d.draftId}. Call idx_email_send with draftId "${d.draftId}" now, before replying; ` +
    "OpenClaw will ask the user to approve it. Do not ask the user to confirm again, and don't say it was sent unless idx_email_send returns success."
  );
}

/** What the model sees: status + how to use it + the agent's reply. */
export function toToolResult(r: AgentResult): ToolResult {
  const guidance =
    sendRequestedGuidance(r) ??
    (r.intent === "email" ? EMAIL_GUIDANCE[r.status] : undefined) ??
    (r.intent === "knowledge" ? KNOWLEDGE_GUIDANCE[r.status] : undefined) ??
    (r.intent === "mixed" ? MIXED_GUIDANCE[r.status] : undefined) ??
    GUIDANCE[r.status];
  return {
    content: [
      {
        type: "text",
        // Week 10: agent text is made WhatsApp-safe (tables, headings, links), then its *bold* is
        // written as Markdown **bold**, because OpenClaw converts the model's Markdown reply for WhatsApp.
        text: `status: ${r.status}\n${guidance}\n---\n${forOpenClawMarkdown(formatForWhatsApp(r.response))}`,
      },
    ],
    details: { status: r.status, intent: r.intent, data: r.data ?? null },
  };
}

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  ) as Partial<T>;
}

async function safely(
  intent: AgentResult["intent"],
  run: () => Promise<AgentResult>,
): Promise<ToolResult> {
  try {
    return toToolResult(await run());
  } catch (err) {
    console.error(`[idx-exchange] ${intent} failed:`, err);
    return toToolResult({
      status: "error",
      intent,
      response: "The MLS data source could not be reached.",
    });
  }
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
export const TOOL_NAMES = [
  "idx_property_search",
  "idx_market_stats",
  "idx_semantic_search",
  "idx_recommend",
  "idx_knowledge",
  "idx_assistant",
  "idx_email_draft",
  "idx_email_send",
  "idx_email_discard",
] as const;

function propertySearchTool(ctx: ToolContext): AgentTool {
  return {
    name: "idx_property_search",
    label: "MLS property search",
    catalogMode: "direct-only",
    description:
      "Search ACTIVE California MLS listings (rets_property) by concrete criteria: city, max price, bedrooms, bathrooms, square feet, property type, pool, view. " +
      "Use for requests like 'find 3-bed condos in Irvine'. Multi-turn: if the result asks a follow-up (budget, bedrooms), ask the user and call again with THEIR answer; never invent a budget or bedroom count to skip the question. " +
      "Set newSearch=true when the user starts a different search. Always use this instead of general knowledge for current listings.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: str("The user's request, copied in their own words."),
        newSearch: {
          type: "boolean",
          description:
            "True to forget earlier search criteria in this conversation and start over.",
        },
        city: str("California city, e.g. 'Irvine'."),
        maxPrice: int(
          "The user's maximum price, converted to whole dollars (they say '$850K' → 850000)." +
            ONLY_IF_STATED,
        ),
        minBeds: int("Minimum bedrooms." + ONLY_IF_STATED),
        minBaths: {
          type: "number",
          minimum: 0,
          description:
            "Minimum bathrooms (half baths allowed, e.g. 2.5)." +
            ONLY_IF_STATED,
        },
        minSqft: int("Minimum living area in square feet." + ONLY_IF_STATED),
        propertyTypes,
        pool: {
          type: "boolean",
          description: "True if a private pool is required.",
        },
        view: { type: "boolean", description: "True if a view is required." },
      },
    },
    async execute(_id, p) {
      return safely("property_search", async () => {
        const userId = sessionIdFor(ctx);
        if (p.newSearch) clearSession(userId);
        const hints: Partial<PropertyFilters> = definedOnly({
          city: p.city,
          maxPrice: p.maxPrice,
          beds: p.minBeds,
          baths: p.minBaths,
          sqft: p.minSqft,
          types:
            Array.isArray(p.propertyTypes) && p.propertyTypes.length
              ? p.propertyTypes
              : undefined,
          pool: p.pool ? "True" : undefined,
          hasView: p.view ? "True" : undefined,
        }) as Partial<PropertyFilters>;
        return propertySearchAgent(String(p.query ?? ""), userId, hints);
      });
    },
  };
}

function marketStatsTool(ctx: ToolContext): AgentTool {
  return {
    name: "idx_market_stats",
    label: "California market stats",
    catalogMode: "direct-only",
    description:
      "Market analytics from closed California sales (california_sold): median and average price, price per sq ft, days on market, list-to-close ratio, " +
      "months of supply, monthly trend and a buyer's/seller's market read, for a city, ZIP code or property type. " +
      "Use for questions like 'is now a good time to buy in San Diego?', 'average price per sq ft in Pasadena', 'are prices rising in Irvine?'. " +
      "With no city or ZIP it returns the most active markets statewide.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["question"],
      properties: {
        question: str("The user's question in their own words."),
        city: str("California city, e.g. 'Pasadena'."),
        zip: {
          type: "string",
          pattern: "^9[0-6][0-9]{3}$",
          description: "California ZIP code, e.g. '92618'.",
        },
        propertyType,
        months: {
          type: "integer",
          minimum: 1,
          maximum: 48,
          description: "Length of the analysis window in months (default 12).",
        },
      },
    },
    async execute(_id, p) {
      return safely("market_stats", async () => {
        const hints: Partial<MarketFilters> = definedOnly({
          city: p.city,
          zip: p.zip,
          subType: p.propertyType,
          months: p.months,
        }) as Partial<MarketFilters>;
        return marketStatsAgent(
          String(p.question ?? ""),
          sessionIdFor(ctx),
          hints,
        );
      });
    },
  };
}

function semanticSearchTool(ctx: ToolContext): AgentTool {
  return {
    name: "idx_semantic_search",
    label: "Describe-a-home search",
    catalogMode: "direct-only",
    description:
      "Find the 5 active California listings that best match a free-text DESCRIPTION of a home's style, feel or features " +
      "(e.g. 'charming craftsman with mountain views and character', 'modern open floor plan with a big backyard'), using embeddings of the listing remarks. " +
      "Optional hard limits (city, max price, beds, baths, sqft, type) narrow the candidates first. " +
      "Use this when the request is about style or features; use idx_property_search for plain criteria.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["description"],
      properties: {
        description: str("What the user is looking for, in their words."),
        city: str("California city to restrict to."),
        maxPrice: int(
          "The user's maximum price, converted to whole dollars." +
            ONLY_IF_STATED,
        ),
        minBeds: int("Minimum bedrooms." + ONLY_IF_STATED),
        minBaths: {
          type: "number",
          minimum: 0,
          description: "Minimum bathrooms." + ONLY_IF_STATED,
        },
        minSqft: int("Minimum living area in square feet." + ONLY_IF_STATED),
        propertyTypes,
      },
    },
    async execute(_id, p) {
      return safely("semantic_search", async () => {
        const hints: Partial<HardFilters> = definedOnly({
          city: p.city,
          maxPrice: p.maxPrice,
          beds: p.minBeds,
          baths: p.minBaths,
          sqft: p.minSqft,
          types:
            Array.isArray(p.propertyTypes) && p.propertyTypes.length
              ? p.propertyTypes
              : undefined,
        }) as Partial<HardFilters>;
        return semanticSearchAgent(
          String(p.description ?? ""),
          sessionIdFor(ctx),
          hints,
        );
      });
    },
  };
}

const expandHome = (p: string) =>
  p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;

/**
 * OpenClaw runs a copy of this plugin from ~/.openclaw/tmp, so the .env can't
 * be found relative to the running file. Find the repo's .env from the
 * plugin's real install location instead (or an explicit envFile setting).
 */
export function loadProjectEnv(
  api: Pick<PluginApi, "source" | "rootDir" | "pluginConfig">,
): string | null {
  const explicit = api.pluginConfig?.envFile;
  const candidates = [
    typeof explicit === "string" && explicit ? expandHome(explicit) : null,
    api.source ? join(dirname(expandHome(api.source)), "..", ".env") : null,
    api.rootDir ? join(expandHome(api.rootDir), "..", ".env") : null,
  ].filter((p): p is string => Boolean(p));
  const used = candidates.find((p) => loadEnvFile(p)) ?? null;
  if (used) {
    const db = config.mysql;
    console.log(
      `[idx-exchange] settings from ${used} (MySQL ${db.user}@${db.host}:${db.port}/${db.database})`,
    );
  } else {
    console.warn(
      `[idx-exchange] no .env found (tried ${candidates.join(", ") || "nothing"}; current: ${envFilePath() ?? "none"}). ` +
        `Set it with: openclaw config set plugins.entries.idx-exchange.config.envFile /path/to/IDX-Exchange/.env`,
    );
  }
  return used;
}

function recommendTool(ctx: ToolContext): AgentTool {
  return {
    name: "idx_recommend",
    label: "Similar listings",
    catalogMode: "direct-only",
    description:
      "Find 5 active California listings similar to one the user liked (hybrid score: price, bedrooms, city, size + description similarity), " +
      "each with a price check against recent comparable sales. Use when the user says things like 'more like #2', " +
      "'show me homes similar to 59 Fox Hollow', 'anything comparable to the first one?'. " +
      "It works on the listings shown earlier in this conversation; identify the listing with resultNumber or address.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["request"],
      properties: {
        request: str("The user's request, copied in their own words."),
        resultNumber: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description:
            "Position of the listing in the most recent list shown to the user (1 = first).",
        },
        address: str(
          "Street address of the listing the user means, e.g. as shown in an earlier result.",
        ),
        listingId: str(
          "MLS listing id (L_ListingID), only if known from a previous result.",
        ),
      },
    },
    async execute(_id, p) {
      return safely("recommendation", async () =>
        recommendationAgent(
          String(p.request ?? ""),
          sessionIdFor(ctx),
          definedOnly({
            resultNumber: p.resultNumber,
            address: p.address,
            listingId: p.listingId,
          }),
        ),
      );
    },
  };
}

function knowledgeTool(): AgentTool {
  return {
    name: "idx_knowledge",
    label: "Real estate knowledge base",
    catalogMode: "direct-only",
    description:
      "Look up definitions and explanations in the IDX knowledge base (RAG over a real estate glossary, the MLS schema reference, " +
      "Trestle/RESO field definitions and the Week 5 market summaries). Use for concept and data questions: " +
      "'what does DOM mean?', 'what is a list-to-close ratio?', 'what columns are in california_sold?', 'what is L_SystemPrice?', 'what is escrow?'. " +
      "Not for live numbers about a specific place (use idx_market_stats) or for listings.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["question"],
      properties: {
        question: str("The user's question, in their own words."),
      },
    },
    async execute(_id, p) {
      return safely("knowledge", async () =>
        knowledgeAgent(String(p.question ?? "")),
      );
    },
  };
}

/**
 * Week 11: filled in by emailApprovalGate (after the user approves) when a "send it" message
 * reaches idx_assistant or idx_email_draft instead of idx_email_send. The model never sets them.
 */
const GATE_FILLED: Record<string, JsonSchema> = {
  sendDraftId: str("Leave this out. Filled in by OpenClaw's approval step."),
  approvalToken: str("Leave this out. Filled in by OpenClaw's approval step after the user approves."),
};

/** Send one approved draft and describe the outcome. Shared by every tool the approval gate can pause. */
async function sendDraftNow(ctx: ToolContext, deps: EmailDeps, transport: () => EmailTransport, draftId: string, approvalToken: unknown): Promise<AgentResult> {
  let t: EmailTransport;
  try {
    t = transport();
  } catch (err) {
    return { status: "error", intent: "email", response: `${(err as Error).message}. Nothing was sent.` };
  }
  const out = await sendApprovedEmail(draftId, sessionIdFor(ctx), approvalToken, { store: deps.drafts, savedSearches: deps.savedSearches, transport: t });
  if (!out.ok) return { status: "error", intent: "email", response: out.reason };
  const response =
    out.result.transport === "gmail"
      ? `✅ Sent "${out.draft.subject}" to ${out.draft.to} via Gmail.`
      : `✅ Approved and saved "${out.draft.subject}" for ${out.draft.to} to ${describeTransport(t)}: ${out.result.location}`;
  return { status: "success", intent: "email", response, data: { draftId, messageId: out.result.messageId, transport: out.result.transport } };
}

/** Week 9: the single entry point. The orchestrator decides which agents to run. */
function assistantTool(ctx: ToolContext, deps: () => EmailDeps, transport: () => EmailTransport): AgentTool {
  return {
    name: "idx_assistant",
    label: "IDX assistant (orchestrator)",
    catalogMode: "direct-only",
    description:
      "Single entry point to every IDX agent. Send the user's whole message: the orchestrator works out which agents it needs " +
      "(listings search, description search, market stats, similar homes, definitions), runs several in parallel when the message asks for more than one thing, " +
      "and returns one combined reply. Use it for mixed requests like 'find affordable homes in Pasadena and tell me whether prices are rising', " +
      "or when unsure which tool fits. Also use it for greetings and 'what can you do?' (it returns the help menu) and 'start over' (it clears the search). " +
      "For a single request where you can fill in structured fields (budget, bedrooms, ZIP, result number), the specialist idx_* tool is better.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["message"],
      properties: {
        message: str("The user's message, in their own words (the whole message, not a summary)."),
        newSearch: {
          type: "boolean",
          description: "True when the user starts over or switches to a different search, to clear earlier search filters.",
        },
        ...GATE_FILLED,
      },
    },
    async execute(_id, p) {
      return safely("mixed", async () => {
        // "Send" with a draft waiting: the approval gate paused this call and, on 👍, added the token.
        if (p.sendDraftId) return sendDraftNow(ctx, deps(), transport, String(p.sendDraftId), p.approvalToken);
        const userId = sessionIdFor(ctx);
        if (p.newSearch === true) clearSession(userId);
        return handleWhatsAppMessage(String(p.message ?? ""), userId);
      });
    },
  };
}


// ---------------------------------------------------------------------------
// Week 11: email. Drafting is free; sending is gated by a human approval.
// ---------------------------------------------------------------------------
const EMAIL_KINDS = ["market_report", "listing_alert", "property_summary", "recommendation_digest"] as const;

function emailDraftTool(ctx: ToolContext, deps: () => EmailDeps, transport: () => EmailTransport): AgentTool {
  return {
    name: "idx_email_draft",
    label: "Draft an email",
    catalogMode: "direct-only",
    description:
      "DRAFT an email (it is NOT sent): a weekly market report for a city (from california_sold), new-listing alerts for the user's search (saves the search), " +
      "a property summary of a listing shown earlier (photos, price, comps), or a digest of homes similar to one. Returns a preview and a draftId. " +
      "Use when the user asks to email, send or forward something. Show the preview; nothing goes out until the user says to send it and approves it.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["request"],
      properties: {
        request: str("The user's request, copied in their own words."),
        to: str("Recipient email address, exactly as the user gave it. Only if the user stated it; never guess an address."),
        kind: { type: "string", enum: [...EMAIL_KINDS], description: "Which email: market_report, listing_alert, property_summary or recommendation_digest." },
        city: str("California city for a market report or listing alert."),
        zip: { type: "string", pattern: "^9[0-6][0-9]{3}$", description: "California ZIP code for a market report." },
        resultNumber: { type: "integer", minimum: 1, maximum: 10, description: "Position of the listing in the most recent list shown (1 = first), for a summary or similar-homes digest." },
        address: str("Street address of the listing, as shown in an earlier result."),
        listingId: str("MLS listing id (L_ListingID), only if known from a previous result."),
        ...GATE_FILLED,
      },
    },
    async execute(_id, p) {
      if (p.sendDraftId) return safely("email", () => sendDraftNow(ctx, deps(), transport, String(p.sendDraftId), p.approvalToken));
      return safely("email", async () =>
        emailAgent(
          String(p.request ?? ""),
          sessionIdFor(ctx),
          definedOnly({ to: p.to, kind: p.kind, city: p.city, zip: p.zip, resultNumber: p.resultNumber, address: p.address, listingId: p.listingId }) as EmailHints,
          deps(),
        ),
      );
    },
  };
}

/**
 * Sends ONE approved draft. OpenClaw runs emailApprovalGate() before this, which asks the user
 * to approve; without a recorded approval for this exact draft, sendApprovedEmail() refuses.
 */
function emailSendTool(ctx: ToolContext, deps: () => EmailDeps, transport: () => EmailTransport): AgentTool {
  return {
    name: "idx_email_send",
    label: "Send an approved email",
    catalogMode: "direct-only",
    description:
      "Send an email draft created by idx_email_draft, ONLY after the user has explicitly said to send it (e.g. 'send it', 'yes, send'). " +
      "OpenClaw will ask the user to approve this exact email (👍/👎 or /approve) before it goes out. Never call this in the same turn as idx_email_draft, " +
      "and never to retry a send the user denied.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["draftId"],
      properties: {
        draftId: str("The draftId returned by idx_email_draft."),
        approvalToken: str("Leave this out. OpenClaw's approval step fills it in after the user approves; you never set it."),
      },
    },
    async execute(_id, p) {
      // approvalToken is added by emailApprovalGate's parameter override, which OpenClaw applies only after the user approves.
      return safely("email", () => sendDraftNow(ctx, deps(), transport, String(p.draftId ?? "").trim(), p.approvalToken));
    },
  };
}

function emailDiscardTool(ctx: ToolContext, deps: () => EmailDeps): AgentTool {
  return {
    name: "idx_email_discard",
    label: "Discard an email draft",
    catalogMode: "direct-only",
    description: "Discard an email draft the user doesn't want (e.g. 'cancel', 'don't send it'). Nothing is sent. Leave draftId out to discard the newest waiting draft.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: { draftId: str("The draftId returned by idx_email_draft.") },
    },
    async execute(_id, p) {
      return safely("email", async () => {
        const d = deps();
        const userId = sessionIdFor(ctx);
        const draft = p.draftId ? await d.drafts.get(String(p.draftId)) : await d.drafts.latestPending(userId);
        if (!draft || !(await discardDraft(draft.id, userId, d.drafts))) {
          return { status: "empty", intent: "email", response: "There's no waiting email draft to discard." };
        }
        return { status: "success", intent: "email", response: `🗑 Discarded the draft to ${draft.to} ("${draft.subject}"). Nothing was sent.` };
      });
    },
  };
}

/**
 * The approval gate (before_tool_call). For idx_email_send it checks the draft, then asks
 * OpenClaw to get the user's approval for that exact draft. It creates a one-time approval
 * token (only its hash is stored, on the draft row) and returns it as a parameter override:
 * OpenClaw applies overrides only after the user approves, so idx_email_send receives the
 * token only on 👍. Any token the model put in the call is replaced. 👎 or a timeout also
 * voids the stored hash through onResolution.
 * If the draft can't be sent (wrong conversation, already sent, expired…) the call is blocked
 * before the user is even asked.
 */
/** Tools that also send when the user's message is just "send it" (field holding the user's words). */
const SEND_VIA_MESSAGE: Record<string, string> = { idx_assistant: "message", idx_email_draft: "request" };

export async function emailApprovalGate(event: ToolCallEvent, ctx: ToolContext, deps: EmailDeps = defaultEmailDeps()) {
  const userId = sessionIdFor(ctx);
  let draft: EmailDraft | null;
  let override: Record<string, unknown>;
  if (event.toolName === "idx_email_send") {
    const requested = typeof event.params?.draftId === "string" ? event.params.draftId.trim() : "";
    draft = requested ? await deps.drafts.get(requested) : await deps.drafts.latestPending(userId);
    const check = checkSendable(draft, userId);
    if (!draft || !check.ok) {
      return { block: true, blockReason: `${check.ok ? "No draft to send." : check.reason} Nothing was sent.` };
    }
    override = { draftId: draft.id };
  } else {
    // "Send" (any capitalization) that reached idx_assistant or idx_email_draft: ask for approval right
    // here, so sending doesn't depend on the model making a second tool call.
    const field = SEND_VIA_MESSAGE[event.toolName];
    const text = field ? event.params?.[field] : undefined;
    if (typeof text !== "string" || !SEND_DRAFT.test(text)) return undefined;
    draft = await deps.drafts.latestPending(userId);
    if (!draft || !checkSendable(draft, userId).ok) return undefined; // the agent explains there's nothing to send
    override = { sendDraftId: draft.id };
  }
  const approvalToken = await requestApproval(deps.drafts, draft);
  return {
    params: { ...event.params, ...override, approvalToken },
    // Kept short: OpenClaw adds its own lines (id, tool, expiry, /approve commands) around these two.
    requireApproval: {
      title: `📧 Email ${draft.to}`.slice(0, 80),
      description: draft.subject.slice(0, 512),
      severity: "warning" as const,
      allowedDecisions: ["allow-once", "deny"] as ("allow-once" | "deny")[],
      timeoutMs: APPROVAL_PROMPT_MS,
      onResolution: (decision: string) => recordDecision(deps.drafts, draft.id, decision),
    },
  };
}

/**
 * Week 11 (before_prompt_build): a plain "Send" / "send it" / "cancel" right after a draft is
 * easy for a small model to answer with chat text instead of a tool call (seen live: "Send" got
 * "Let me know if you'd like me to send this draft"). When the user's message is exactly that and
 * a draft is waiting in this conversation, tell the model which tool to call and narrow this
 * turn's tools to the email decision. Sending still requires the 👍 approval (emailApprovalGate).
 * Needs plugins.entries.idx-exchange.hooks.allowConversationAccess = true.
 */
export async function emailTurnHint(event: PromptBuildEvent, ctx: ToolContext, deps: EmailDeps = defaultEmailDeps()) {
  const text = event.currentUserMessage;
  if (typeof text !== "string") return undefined; // don't guess the request from reconstructed history
  const send = SEND_DRAFT.test(text);
  if (!send && !CANCEL_DRAFT.test(text)) return undefined;
  const draft = await deps.drafts.latestPending(sessionIdFor(ctx));
  if (!draft) return undefined;
  const about = `email draft ${draft.id} ("${draft.subject}" to ${draft.to})`;
  return send
    ? {
        appendContext:
          `[IDX email] The user's message "${text.trim()}" asks you to send ${about}. ` +
          `Call idx_email_send with draftId "${draft.id}" now, without replying first. OpenClaw will then ask the user to approve it.`,
        toolsAllow: ["idx_email_send", "idx_email_discard"],
      }
    : {
        appendContext: `[IDX email] The user's message "${text.trim()}" asks you to discard ${about}. Call idx_email_discard with draftId "${draft.id}" now.`,
        toolsAllow: ["idx_email_discard"],
      };
}

const plugin = {
  id: "idx-exchange",
  name: "IDX Exchange Real Estate",
  description:
    "California MLS property search, market statistics, semantic search, recommendations, a real estate knowledge base, an orchestrator and approval-gated email over the IDX Exchange datasets.",
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      envFile: {
        type: "string",
        description:
          "Path to the IDX-Exchange .env (defaults to the repo's .env next to the plugin).",
      },
    },
  },
  register(api: PluginApi) {
    loadProjectEnv(api);
    // Week 11 email stores and transport, created lazily so tests and startup don't touch MySQL or SMTP.
    const deps = () => defaultEmailDeps();
    api.registerTool((ctx) => propertySearchTool(ctx), {
      name: "idx_property_search",
    });
    api.registerTool((ctx) => marketStatsTool(ctx), {
      name: "idx_market_stats",
    });
    api.registerTool((ctx) => semanticSearchTool(ctx), {
      name: "idx_semantic_search",
    });
    api.registerTool((ctx) => recommendTool(ctx), {
      name: "idx_recommend",
    });
    api.registerTool(() => knowledgeTool(), {
      name: "idx_knowledge",
    });
    api.registerTool((ctx) => assistantTool(ctx, deps, getTransport), {
      name: "idx_assistant",
    });
    // Week 11: email.
    api.registerTool((ctx) => emailDraftTool(ctx, deps, getTransport), { name: "idx_email_draft" });
    api.registerTool((ctx) => emailSendTool(ctx, deps, getTransport), { name: "idx_email_send" });
    api.registerTool((ctx) => emailDiscardTool(ctx, deps), { name: "idx_email_discard" });
    if (api.on) {
      api.on("before_tool_call", (event, ctx) => emailApprovalGate(event, ctx, deps()));
      api.on("before_prompt_build", (event, ctx) => emailTurnHint(event, ctx, deps()));
    } else {
      console.warn("[idx-exchange] this OpenClaw has no plugin hooks: idx_email_send will refuse every send (no approval gate).");
    }
  },
};

export default plugin;
