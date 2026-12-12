/**
 * Week 11 — email drafts.
 *
 * Every email starts life as a draft. Nothing in src/ sends an email on its
 * own: sending needs a draft id AND an approval the user gave for that exact
 * draft (see approval.ts and send.ts).
 */

export type EmailKind =
  | "market_report" // weekly market report from california_sold
  | "listing_alert" // new listings matching a saved search (rets_property)
  | "property_summary" // one listing: photos, price, comps
  | "recommendation_digest"; // similar homes with comp checks (Week 7)

export type DraftStatus =
  | "pending_approval" // waiting for the user; the only status that can be sent
  | "sending" // claimed by one send attempt (stops double sends)
  | "sent"
  | "failed" // the transport refused; nothing was delivered
  | "discarded"
  | "expired";

export interface EmailContent {
  subject: string;
  html: string;
  text: string; // plain-text alternative, also used for the WhatsApp preview
}

export interface EmailDraft extends EmailContent {
  id: string; // short random id, e.g. "a3f9c2d1"
  userId: string; // the conversation that created it; only it can send it
  kind: EmailKind;
  to: string;
  contentHash: string; // sha256 of to + subject + html + text, checked again at send time
  status: DraftStatus;
  createdAt: Date;
  expiresAt: Date;
  sentAt?: Date | null;
  messageId?: string | null;
  transport?: string | null;
  error?: string | null;
  /** Listing ids in a listing alert, so the next alert only shows new ones. */
  listingIds?: string[];
  savedSearchId?: number | null;
  /** sha256 of the one-time approval token (approval.ts); null when no approval is pending. */
  approvalTokenHash?: string | null;
  approvalRequestedAt?: Date | null;
}
