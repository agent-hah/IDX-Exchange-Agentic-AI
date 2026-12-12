import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DraftStore } from "./store.ts";
import type { EmailDraft } from "./types.ts";

/**
 * Week 11 — approval tokens: how the send tool knows the user approved.
 *
 * In OpenClaw, the plugin's before_tool_call hook pauses every idx_email_send
 * call and asks the user (👍/👎 on WhatsApp, or /approve). Before asking, the
 * hook creates a random one-time token, stores only its hash on the draft row
 * (bound to the draft's content hash), and returns the token as a parameter
 * override. OpenClaw applies a hook's parameter overrides ONLY AFTER the user
 * approves, so the token reaches the tool only on 👍. On 👎, a timeout or no
 * approval route, the call is blocked and the token is never delivered.
 *
 * The model never sees the token, and it is stored only as a hash. It's
 * single-use: claim() checks and clears it in the same UPDATE. It expires once
 * the approval window plus a minute has passed.
 *
 * The record lives in MySQL, not in memory, so it doesn't matter which copy
 * of the plugin code runs the hook and which runs the tool.
 */

export const APPROVAL_PROMPT_MS = 5 * 60_000; // how long OpenClaw waits for the user's decision
export const APPROVAL_TTL_MS = APPROVAL_PROMPT_MS + 60_000; // token validity, counted from the request

export function approvalTokenHash(token: string, contentHash: string): string {
  return createHash("sha256").update(`${token}:${contentHash}`).digest("hex");
}

/** Gate step: create the token for this draft and remember its hash. Returns the token. */
export async function requestApproval(store: DraftStore, draft: EmailDraft, now = new Date()): Promise<string> {
  const token = randomBytes(16).toString("hex");
  await store.setApproval(draft.id, approvalTokenHash(token, draft.contentHash), now);
  return token;
}

/** onResolution: anything but allow-once (deny, timeout, cancelled…) voids the token. */
export async function recordDecision(store: DraftStore, draftId: string, decision: string): Promise<void> {
  if (decision !== "allow-once") await store.clearApproval(draftId);
}

/** Send step: does this token prove approval of this draft's current content? */
export function verifyApproval(draft: EmailDraft, token: unknown, now = new Date()): boolean {
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return false;
  if (!draft.approvalTokenHash || !draft.approvalRequestedAt) return false;
  if (now.getTime() - draft.approvalRequestedAt.getTime() > APPROVAL_TTL_MS) return false;
  const expected = Buffer.from(draft.approvalTokenHash, "hex");
  const actual = Buffer.from(approvalTokenHash(token, draft.contentHash), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
