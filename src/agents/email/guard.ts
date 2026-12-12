import { createHash, randomBytes } from "node:crypto";
import type { EmailContent, EmailDraft } from "./types.ts";

/**
 * Week 11 — safety checks shared by drafting and sending. Pure functions, so
 * the guardrail test suite can cover every rule without a database or SMTP.
 */

export const MAX_HTML_BYTES = 300_000; // well under Gmail's clipping point for anything we generate
export const MAX_LISTINGS_PER_EMAIL = 10; // queries still cap at 50 rows (handbook rule)

/** One plain address. No display names, lists, or line breaks (header injection). */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export type Check = { ok: true } | { ok: false; reason: string };

export function validateRecipient(to: unknown): Check {
  if (typeof to !== "string" || !to.trim()) return { ok: false, reason: "No recipient email address." };
  const addr = to.trim();
  if (/[\r\n]/.test(addr)) return { ok: false, reason: "The address contains a line break." };
  if (/[,;\s<>]/.test(addr)) return { ok: false, reason: "Only one plain email address is allowed per email." };
  if (addr.length > 254 || !ADDRESS.test(addr)) return { ok: false, reason: `"${addr}" isn't a valid email address.` };
  return { ok: true };
}

/** First email address in a piece of text, e.g. "send it to Jane.Doe@gmail.com please". */
export function extractEmailAddress(text: string): string | null {
  const m = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/);
  return m ? m[0].replace(/[.]+$/, "") : null;
}

/** Subjects become a header: one line, no control characters, bounded. */
export function cleanSubject(subject: string): string {
  return subject.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
}

export function checkContent(c: EmailContent): Check {
  if (!c.subject.trim()) return { ok: false, reason: "The email has no subject." };
  if (cleanSubject(c.subject) !== c.subject) return { ok: false, reason: "The subject contains line breaks or control characters." };
  if (Buffer.byteLength(c.html, "utf8") > MAX_HTML_BYTES) return { ok: false, reason: "The email is too large." };
  // Script in real markup only: escaped listing text like "&lt;img onerror=…" is harmless and allowed.
  if (/<script\b|<[^>]*\son\w+\s*=|<[^>]*(?:href|src)\s*=\s*["']?\s*(?:javascript|vbscript|data):/i.test(c.html)) {
    return { ok: false, reason: "The email HTML contains script content." };
  }
  return { ok: true };
}

/** Fingerprint of exactly what will be sent. Approval is tied to this. */
export function contentHash(d: Pick<EmailDraft, "to" | "subject" | "html" | "text">): string {
  return createHash("sha256").update([d.to, d.subject, d.html, d.text].join("\u0000")).digest("hex");
}

export function newDraftId(): string {
  return randomBytes(4).toString("hex");
}

/** Can this draft be sent now? Everything except the approval itself. */
export function checkSendable(d: EmailDraft | null, userId: string, now = new Date()): Check {
  if (!d) return { ok: false, reason: "No draft with that id." };
  if (d.userId !== userId) return { ok: false, reason: "That draft belongs to a different conversation." };
  if (d.status === "sent") return { ok: false, reason: "That draft was already sent." };
  if (d.status === "discarded") return { ok: false, reason: "That draft was discarded." };
  if (d.status === "sending") return { ok: false, reason: "That draft is already being sent." };
  if (d.status === "expired" || d.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "That draft expired. Ask me to draft it again." };
  }
  if (d.status !== "pending_approval") return { ok: false, reason: `That draft can't be sent (status: ${d.status}).` };
  if (contentHash(d) !== d.contentHash) return { ok: false, reason: "The draft changed after it was created." };
  const to = validateRecipient(d.to);
  if (!to.ok) return to;
  return checkContent(d);
}

export function checkRateLimit(sentInLastDay: number, dailyLimit: number): Check {
  return sentInLastDay >= dailyLimit
    ? { ok: false, reason: `Daily email limit reached (${dailyLimit} per 24 hours). Try again tomorrow.` }
    : { ok: true };
}

/**
 * Remove secrets from text that might be logged or shown (transport errors
 * can echo SMTP responses). Replaces each secret value, plus anything that
 * looks like an auth header or password assignment.
 */
export function redactSecrets(text: string, secrets: (string | null | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  return out
    .replace(/\b(AUTH\s+(?:PLAIN|LOGIN)\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(pass(?:word)?\s*[=:]\s*)\S+/gi, "$1[redacted]");
}

/** "jane.doe@gmail.com" → "ja•••@gmail.com", for previews and logs. */
export function maskAddress(addr: string): string {
  const [local, domain] = addr.split("@");
  if (!local || !domain) return "•••";
  return `${local.slice(0, 2)}•••@${domain}`;
}
