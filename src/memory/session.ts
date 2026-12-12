import type { EmailKind } from "../agents/email/types.ts";
import type { PropertyFilters } from "../agents/propertySearch/parser.ts";

/**
 * Per-user conversation state (Week 4). In memory, so it resets when the
 * process restarts; revisit before the WhatsApp weeks.
 *
 * Writers: propertySearch (filters), semanticSearch (lastResults, city).
 * Readers: all agents (city as a fallback location).
 * Week 11: the email agent reads the search filters (for alerts) and lastResults
 * ("email me #2"), and writes email / pendingEmail.
 */
export interface UserSession extends Partial<PropertyFilters> {
  lastResults?: unknown[];
  conversationStep: number;
  /** Week 11: the address the user last asked to email, reused for "email me…". */
  email?: string;
  /** Week 11: an email request waiting for an address ("what email should I use?"). */
  pendingEmail?: { kind: EmailKind | null; text: string } | undefined;
}

const sessions = new Map<string, UserSession>();

export function getSession(userId: string): UserSession {
  let s = sessions.get(userId);
  if (!s) {
    s = { conversationStep: 0 };
    sessions.set(userId, s);
  }
  return s;
}

export function updateSession(userId: string, updates: Partial<UserSession>) {
  sessions.set(userId, { ...getSession(userId), ...updates });
}

export function clearSession(userId: string) {
  sessions.delete(userId);
}
