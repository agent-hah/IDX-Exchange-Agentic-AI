import { config, emailPassword } from "../../config.ts";
import { approvalTokenHash, verifyApproval } from "./approval.ts";
import {
  checkContent,
  checkRateLimit,
  checkSendable,
  cleanSubject,
  contentHash,
  newDraftId,
  redactSecrets,
  validateRecipient,
} from "./guard.ts";
import type { DraftStore, SavedSearchStore } from "./store.ts";
import type { EmailTransport, SendResult } from "./transport.ts";
import type { EmailContent, EmailDraft, EmailKind } from "./types.ts";

/**
 * Week 11 — the handbook's two steps.
 *
 *   STEP 1  draftEmail()          stores a draft (status pending_approval). Never sends.
 *   STEP 2  sendApprovedEmail()   sends ONE draft, only with an approval for that
 *                                 exact content, then marks it sent.
 *
 * sendApprovedEmail() re-checks everything at send time, in this order:
 *   1. the approval token proves the user approved this draft's content (approval.ts)
 *   2. the draft exists, belongs to this conversation, is pending, not expired,
 *      unchanged since drafting, with a valid single recipient and safe content
 *   3. the user is under the daily send limit
 *   4. claim(): pending_approval → sending and the token cleared, atomically
 *      (no double sends, no token reuse)
 * Only then does it call the transport.
 */

export interface DraftInput extends EmailContent {
  kind: EmailKind;
  to: string;
  listingIds?: string[] | undefined;
  savedSearchId?: number | null | undefined;
}

export type DraftOutcome = { ok: true; draft: EmailDraft } | { ok: false; reason: string };

export async function draftEmail(userId: string, input: DraftInput, store: DraftStore, now = new Date()): Promise<DraftOutcome> {
  const to = input.to.trim();
  const recipient = validateRecipient(to);
  if (!recipient.ok) return recipient;
  const content = { subject: cleanSubject(input.subject), html: input.html, text: input.text };
  const safe = checkContent(content);
  if (!safe.ok) return safe;

  const draft: EmailDraft = {
    id: newDraftId(),
    userId,
    kind: input.kind,
    to,
    ...content,
    contentHash: contentHash({ to, ...content }),
    status: "pending_approval",
    createdAt: now,
    expiresAt: new Date(now.getTime() + config.email.draftTtlMinutes * 60_000),
    listingIds: input.listingIds ?? [],
    savedSearchId: input.savedSearchId ?? null,
  };
  await store.insert(draft);
  return { ok: true, draft };
}

export type SendOutcome =
  | { ok: true; draft: EmailDraft; result: SendResult }
  | { ok: false; reason: string; draft?: EmailDraft | null };

export interface SendDeps {
  store: DraftStore;
  transport: EmailTransport;
  savedSearches?: SavedSearchStore | undefined;
  now?: Date | undefined;
}

export async function sendApprovedEmail(draftId: string, userId: string, approvalToken: unknown, deps: SendDeps): Promise<SendOutcome> {
  const now = deps.now ?? new Date();
  const draft = await deps.store.get(draftId);

  // 1. Proof of the human approval for exactly this content.
  if (!draft || !verifyApproval(draft, approvalToken, now)) {
    return { ok: false, reason: "This email hasn't been approved. Nothing was sent.", draft };
  }

  // 2. The draft itself.
  const sendable = checkSendable(draft, userId, now);
  if (!sendable.ok) return { ok: false, reason: `${sendable.reason} Nothing was sent.`, draft };

  // 3. Rate limit.
  const sent = await deps.store.countSentSince(userId, new Date(now.getTime() - 24 * 3600_000));
  const limit = checkRateLimit(sent, config.email.dailyLimit);
  if (!limit.ok) return { ok: false, reason: `${limit.reason} Nothing was sent.`, draft };

  // 4. Claim it (and use up the token), so a second attempt can't send it again.
  if (!(await deps.store.claim(draftId, approvalTokenHash(String(approvalToken), draft.contentHash)))) {
    return { ok: false, reason: "That draft is no longer waiting to be sent. Nothing was sent.", draft };
  }

  try {
    const result = await deps.transport.send(draft!);
    await deps.store.finish(draftId, { status: "sent", messageId: result.messageId, transport: result.transport });
    if (draft!.kind === "listing_alert" && draft!.savedSearchId && deps.savedSearches) {
      await deps.savedSearches.markAlerted(draft!.savedSearchId, draft!.listingIds ?? []);
    }
    return { ok: true, draft: { ...draft!, status: "sent" }, result };
  } catch (err) {
    const reason = redactSecrets((err as Error).message, [emailPassword()]);
    await deps.store.finish(draftId, { status: "failed", transport: deps.transport.name, error: reason });
    return { ok: false, reason: `Sending failed: ${reason}`, draft };
  }
}

export async function discardDraft(draftId: string, userId: string, store: DraftStore): Promise<boolean> {
  return store.discard(draftId, userId);
}
