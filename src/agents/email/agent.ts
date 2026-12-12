import { getSession, updateSession, type UserSession } from "../../memory/session.ts";
import type { AgentResult } from "../../types.ts";
import { parseMarketQuery } from "../marketStats/parser.ts";
import { parsePropertyQuery, type PropertyFilters } from "../propertySearch/parser.ts";
import { ADDRESS, resolveListingReference } from "../recommendation/intent.ts";
import { findListingByAddress } from "../recommendation/queries.ts";
import {
  composeListingAlert,
  composeMarketReport,
  composePropertySummary,
  composeRecommendationDigest,
  saveSearch,
  type Composed,
} from "./compose.ts";
import { extractEmailAddress, maskAddress, validateRecipient } from "./guard.ts";
import { CANCEL_DRAFT, SEND_DRAFT, emailKind } from "./intent.ts";
import { discardDraft, draftEmail } from "./send.ts";
import { MySqlDraftStore, MySqlSavedSearchStore, type DraftStore, type SavedSearchStore } from "./store.ts";
import type { EmailDraft, EmailKind } from "./types.ts";

/**
 * Week 11 — the email agent. It DRAFTS emails; it cannot send them.
 *
 *   "email me the weekly market report for Irvine at jane@gmail.com"
 *     1. who to:  the address in the message, the structured hint, or the one used earlier
 *     2. what:    market report / listing alert / property summary / recommendation digest
 *     3. compose: query MySQL and fill the template (compose.ts, templates.ts)
 *     4. draft:   store it as pending_approval and return a preview (status "pending_approval")
 *
 * Sending is a separate tool (idx_email_send) behind OpenClaw's approval
 * prompt; see openclaw-plugin/index.ts and send.ts.
 */

export interface EmailHints {
  to?: string;
  kind?: EmailKind;
  city?: string;
  zip?: string;
  resultNumber?: number;
  address?: string;
  listingId?: string;
}

export interface EmailAgentData {
  draftId?: string | undefined;
  to?: string | undefined;
  subject?: string | undefined;
  kind?: EmailKind | undefined;
  expiresAt?: string | undefined;
  savedSearch?: string | undefined;
  /** "send_requested": the user said "send it", so the model should call idx_email_send now. */
  action?: "send_requested" | undefined;
}

/** What the agent needs from outside; tests pass in-memory stores and fake composers. */
export interface EmailDeps {
  drafts: DraftStore;
  savedSearches: SavedSearchStore;
  compose: {
    marketReport: typeof composeMarketReport;
    listingAlert: typeof composeListingAlert;
    propertySummary: typeof composePropertySummary;
    recommendationDigest: typeof composeRecommendationDigest;
    findListingByAddress: typeof findListingByAddress;
  };
}

let defaults: EmailDeps | null = null;
export function defaultEmailDeps(): EmailDeps {
  defaults ??= {
    drafts: new MySqlDraftStore(),
    savedSearches: new MySqlSavedSearchStore(),
    compose: {
      marketReport: composeMarketReport,
      listingAlert: composeListingAlert,
      propertySummary: composePropertySummary,
      recommendationDigest: composeRecommendationDigest,
      findListingByAddress,
    },
  };
  return defaults;
}

const KIND_LABEL: Record<EmailKind, string> = {
  market_report: "Weekly market report",
  listing_alert: "New listing alert",
  property_summary: "Property summary",
  recommendation_digest: "Recommendation digest",
};

const WHAT_TO_EMAIL =
  "What should I email? For example: the weekly market report for a city, new-listing alerts for your current search, " +
  'a summary of a listing ("#2"), or homes similar to one ("similar to #2").';

/** Remove the address (and a leading "to"/"at") so it doesn't confuse the city and address parsers. */
function withoutAddress(text: string, address: string | null): string {
  if (!address) return text;
  const escaped = address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`\\s*(?:\\bto\\b|\\bat\\b)?\\s*${escaped}`, "i"), "").trim();
}

export function previewText(d: EmailDraft, ttlMinutes: number): string {
  const body = d.text.length > 1200 ? `${d.text.slice(0, 1200).replace(/\n[^\n]*$/, "")}\n…` : d.text;
  return [
    `📧 *Email draft* (not sent yet) · ${KIND_LABEL[d.kind]}`,
    `*To:* ${d.to}`,
    `*Subject:* ${d.subject}`,
    "",
    body,
    "",
    `Reply *send* to email it, or *cancel* to discard it. You'll be asked to approve before anything is sent. (Draft ${d.id}, expires in ${ttlMinutes} min.)`,
  ].join("\n");
}

function sessionFilters(s: UserSession): Partial<PropertyFilters> {
  const out: Record<string, unknown> = {};
  for (const k of ["city", "maxPrice", "beds", "baths", "sqft", "type", "types", "pool", "hasView"] as const) {
    if (s[k] !== undefined && s[k] !== null) out[k] = s[k];
  }
  return out as Partial<PropertyFilters>;
}

export async function emailAgent(
  message: string,
  userId: string,
  hints: EmailHints = {},
  deps: EmailDeps = defaultEmailDeps(),
): Promise<AgentResult<EmailAgentData>> {
  const intent = "email" as const;
  try {
    const session = getSession(userId);

    // "send it" / "cancel": decisions about the waiting draft. Sending itself needs the
    // approval-gated tool, so here we only point at the draft.
    if (CANCEL_DRAFT.test(message)) {
      const pending = await deps.drafts.latestPending(userId);
      if (!pending) return { status: "empty", intent, response: "There's no email draft waiting, so there's nothing to cancel." };
      await discardDraft(pending.id, userId, deps.drafts);
      return { status: "success", intent, response: `🗑 Discarded the draft to ${pending.to} ("${pending.subject}"). Nothing was sent.`, data: { draftId: pending.id } };
    }
    if (SEND_DRAFT.test(message)) {
      const pending = await deps.drafts.latestPending(userId);
      if (!pending) return { status: "empty", intent, response: "There's no email draft waiting to be sent. What would you like me to email?" };
      return {
        status: "pending_approval",
        intent,
        response: `Sending draft ${pending.id} to ${pending.to} ("${pending.subject}"). It goes out only after you approve it in the prompt.`,
        data: { draftId: pending.id, to: pending.to, subject: pending.subject, kind: pending.kind, action: "send_requested" },
      };
    }

    // 1. Recipient.
    const inText = extractEmailAddress(message);
    const to = hints.to?.trim() || inText || session.email;
    const text = withoutAddress(message, inText);
    const pending = session.pendingEmail;
    const kind: EmailKind | null = hints.kind ?? emailKind(text) ?? pending?.kind ?? null;
    if (!to) {
      updateSession(userId, { pendingEmail: { kind, text: text || pending?.text || "" } });
      return { status: "needs_input", intent, response: "What email address should I send it to?" };
    }
    const valid = validateRecipient(to);
    if (!valid.ok) return { status: "needs_input", intent, response: `${valid.reason} What email address should I use?` };
    updateSession(userId, { email: to });

    // 2. Which email. A bare address answers the earlier question, so use the earlier request.
    const request = kind && text ? text : pending?.text || text;
    if (!kind) {
      updateSession(userId, { pendingEmail: { kind: null, text: request } });
      return { status: "needs_input", intent, response: WHAT_TO_EMAIL };
    }
    updateSession(userId, { pendingEmail: undefined });

    // 3. Compose.
    let composed: Composed;
    let savedLabel: string | undefined;
    if (kind === "market_report") {
      const parsed = parseMarketQuery(request);
      const city = hints.city ?? parsed.city ?? session.city ?? null;
      const zip = hints.zip ?? parsed.zip ?? null;
      composed = await deps.compose.marketReport({ city, zip, subType: parsed.subType });
      if (!composed.ok && !city && !zip) {
        updateSession(userId, { pendingEmail: { kind, text: request } });
        return { status: "needs_input", intent, response: "Which city should the weekly market report cover?" };
      }
    } else if (kind === "listing_alert") {
      const parsed = parsePropertyQuery(request);
      const filters: Partial<PropertyFilters> = { ...sessionFilters(session) };
      for (const [k, v] of Object.entries(parsed)) if (v !== null && v !== undefined) (filters as Record<string, unknown>)[k] = v;
      if (hints.city) filters.city = hints.city;
      let saved = await saveSearch(deps.savedSearches, to, filters);
      if (!saved) {
        // No search in this conversation: use the newest saved search for this address ("check my alerts").
        const existing = await deps.savedSearches.listFor(to);
        saved = existing[existing.length - 1] ?? null;
      }
      if (!saved) {
        updateSession(userId, { pendingEmail: { kind, text: request } });
        return { status: "needs_input", intent, response: "Which city (and budget or bedrooms) should the listing alert watch? Or search first and then say \"email me alerts for this search\"." };
      }
      savedLabel = saved.label;
      composed = await deps.compose.listingAlert(saved);
    } else if (kind === "property_summary") {
      const shown = (session.lastResults ?? []) as { L_ListingID: string; L_Address: string }[];
      let id = hints.listingId ?? resolveListingReference(request, shown, hints);
      if (!id) {
        const address = hints.address ?? request.match(ADDRESS)?.[1];
        id = address ? ((await deps.compose.findListingByAddress(address, session.city ?? null))?.L_ListingID ?? null) : null;
      }
      if (!id) {
        updateSession(userId, { pendingEmail: { kind, text: request } });
        return { status: "needs_input", intent, response: 'Which listing should I summarize? Search first and say e.g. "email me #2", or give me its address.' };
      }
      composed = await deps.compose.propertySummary(String(id));
    } else {
      composed = await deps.compose.recommendationDigest(request, userId, hints);
    }
    if (!composed.ok) return { status: "empty", intent, response: composed.reason };

    // 4. Draft. Nothing is sent here.
    const drafted = await draftEmail(userId, { kind, to, ...composed.content, listingIds: composed.listingIds, savedSearchId: composed.savedSearchId }, deps.drafts);
    if (!drafted.ok) return { status: "needs_input", intent, response: drafted.reason };
    const d = drafted.draft;
    const ttl = Math.round((d.expiresAt.getTime() - d.createdAt.getTime()) / 60_000);
    console.log(`[idx-exchange] email draft ${d.id} (${d.kind}) for ${maskAddress(d.to)} created`);
    return {
      status: "pending_approval",
      intent,
      response: (savedLabel ? `💾 Saved your search "${savedLabel}" for alerts.\n\n` : "") + previewText(d, ttl),
      data: { draftId: d.id, to: d.to, subject: d.subject, kind: d.kind, expiresAt: d.expiresAt.toISOString(), savedSearch: savedLabel },
    };
  } catch (error) {
    console.error("Email Agent Error:", error);
    return { status: "error", intent, response: "Sorry, I hit an issue while preparing the email. Please try again." };
  }
}
