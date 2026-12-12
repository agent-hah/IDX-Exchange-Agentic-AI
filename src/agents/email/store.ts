import { query } from "../../db/connection.ts";
import type { PropertyFilters } from "../propertySearch/parser.ts";
import type { DraftStatus, EmailDraft, EmailKind } from "./types.ts";

/**
 * Week 11 — where drafts and saved searches live.
 *
 * MySQL in production (email_drafts, saved_searches), so a draft survives a
 * Gateway restart and every email has an audit trail: who, what, when, and
 * whether it was sent. An in-memory version with the same interface backs the
 * unit tests.
 *
 * Timestamps are always passed from Node, never NOW(): the MySQL container
 * runs in UTC while mysql2 writes dates in local time.
 *
 * claim() is the double-send guard: it moves a draft from pending_approval to
 * sending and clears its approval token in one conditional UPDATE, so two send
 * attempts can't both win and a token can't be used twice.
 */

export interface DraftStore {
  insert(d: EmailDraft): Promise<void>;
  get(id: string): Promise<EmailDraft | null>;
  latestPending(userId: string): Promise<EmailDraft | null>;
  /** Remember the hash of a new approval token (replaces any earlier one). */
  setApproval(id: string, tokenHash: string, at: Date): Promise<void>;
  clearApproval(id: string): Promise<void>;
  /** pending_approval → sending, only if the approval token hash still matches; clears it (single use). */
  claim(id: string, tokenHash: string): Promise<boolean>;
  finish(id: string, patch: { status: "sent" | "failed"; messageId?: string | null; transport?: string; error?: string | null }): Promise<void>;
  discard(id: string, userId: string): Promise<boolean>;
  countSentSince(userId: string, since: Date): Promise<number>;
}

export interface SavedSearch {
  id: number;
  recipient: string;
  label: string;
  filters: Partial<PropertyFilters>;
  sentListingIds: string[];
  createdAt: Date;
  lastAlertAt: Date | null;
}

export interface SavedSearchStore {
  save(recipient: string, label: string, filters: Partial<PropertyFilters>): Promise<SavedSearch>;
  listFor(recipient: string): Promise<SavedSearch[]>;
  markAlerted(id: number, listingIds: string[]): Promise<void>;
}

/** Status as stored, except a pending draft past its expiry reads as expired. */
function effectiveStatus(d: EmailDraft, now = new Date()): DraftStatus {
  return d.status === "pending_approval" && d.expiresAt.getTime() <= now.getTime() ? "expired" : d.status;
}

// ---------------------------------------------------------------------------
// In memory (unit tests)
// ---------------------------------------------------------------------------
export class MemoryDraftStore implements DraftStore {
  drafts = new Map<string, EmailDraft>();

  async insert(d: EmailDraft) {
    this.drafts.set(d.id, { ...d });
  }
  async get(id: string) {
    const d = this.drafts.get(id);
    return d ? { ...d, status: effectiveStatus(d) } : null;
  }
  async latestPending(userId: string) {
    const pending = [...this.drafts.values()]
      .filter((d) => d.userId === userId && effectiveStatus(d) === "pending_approval")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return pending[0] ? { ...pending[0] } : null;
  }
  async setApproval(id: string, tokenHash: string, at: Date) {
    const d = this.drafts.get(id);
    if (d) Object.assign(d, { approvalTokenHash: tokenHash, approvalRequestedAt: at });
  }
  async clearApproval(id: string) {
    const d = this.drafts.get(id);
    if (d) Object.assign(d, { approvalTokenHash: null, approvalRequestedAt: null });
  }
  async claim(id: string, tokenHash: string) {
    const d = this.drafts.get(id);
    if (!d || effectiveStatus(d) !== "pending_approval" || d.approvalTokenHash !== tokenHash) return false;
    Object.assign(d, { status: "sending", approvalTokenHash: null });
    return true;
  }
  async finish(id: string, patch: Parameters<DraftStore["finish"]>[1]) {
    const d = this.drafts.get(id);
    if (!d) return;
    Object.assign(d, patch, patch.status === "sent" ? { sentAt: new Date() } : {});
  }
  async discard(id: string, userId: string) {
    const d = this.drafts.get(id);
    if (!d || d.userId !== userId || effectiveStatus(d) !== "pending_approval") return false;
    d.status = "discarded";
    return true;
  }
  async countSentSince(userId: string, since: Date) {
    return [...this.drafts.values()].filter(
      (d) => d.userId === userId && d.status === "sent" && (d.sentAt?.getTime() ?? 0) >= since.getTime(),
    ).length;
  }
}

export class MemorySavedSearchStore implements SavedSearchStore {
  rows: SavedSearch[] = [];
  async save(recipient: string, label: string, filters: Partial<PropertyFilters>) {
    let s = this.rows.find((r) => r.recipient === recipient && r.label === label);
    if (s) s.filters = filters;
    else this.rows.push((s = { id: this.rows.length + 1, recipient, label, filters, sentListingIds: [], createdAt: new Date(), lastAlertAt: null }));
    return { ...s };
  }
  async listFor(recipient: string) {
    return this.rows.filter((r) => r.recipient === recipient).map((r) => ({ ...r }));
  }
  async markAlerted(id: number, listingIds: string[]) {
    const s = this.rows.find((r) => r.id === id);
    if (s) {
      s.sentListingIds = [...new Set([...s.sentListingIds, ...listingIds])];
      s.lastAlertAt = new Date();
    }
  }
}

// ---------------------------------------------------------------------------
// MySQL
// ---------------------------------------------------------------------------
let tablesReady: Promise<void> | null = null;

export function ensureEmailTables(): Promise<void> {
  tablesReady ??= (async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS email_drafts (
        id             CHAR(8)      NOT NULL PRIMARY KEY,
        user_id        VARCHAR(191) NOT NULL,
        kind           VARCHAR(32)  NOT NULL,
        recipient      VARCHAR(254) NOT NULL,
        subject        VARCHAR(255) NOT NULL,
        html           MEDIUMTEXT   NOT NULL,
        text_body      MEDIUMTEXT   NOT NULL,
        content_hash   CHAR(64)     NOT NULL,
        status         VARCHAR(20)  NOT NULL,
        listing_ids    JSON         NULL,
        saved_search_id INT         NULL,
        created_at     DATETIME     NOT NULL,
        expires_at     DATETIME     NOT NULL,
        sent_at        DATETIME     NULL,
        message_id     VARCHAR(255) NULL,
        transport      VARCHAR(20)  NULL,
        error          VARCHAR(500) NULL,
        approval_token_hash   CHAR(64) NULL,
        approval_requested_at DATETIME NULL,
        KEY idx_user_status (user_id, status),
        KEY idx_sent (user_id, sent_at)
      ) CHARACTER SET utf8mb4`);
    // Tables created before the approval-token columns existed get them now.
    const cols = await query<{ COLUMN_NAME: string }>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'email_drafts' AND COLUMN_NAME = 'approval_token_hash'`,
    );
    if (cols.length === 0) {
      await query("ALTER TABLE email_drafts ADD COLUMN approval_token_hash CHAR(64) NULL, ADD COLUMN approval_requested_at DATETIME NULL");
    }
    await query(`
      CREATE TABLE IF NOT EXISTS saved_searches (
        id               INT          NOT NULL AUTO_INCREMENT PRIMARY KEY,
        recipient        VARCHAR(254) NOT NULL,
        label            VARCHAR(191) NOT NULL,
        filters          JSON         NOT NULL,
        sent_listing_ids JSON         NOT NULL,
        created_at       DATETIME     NOT NULL,
        last_alert_at    DATETIME     NULL,
        UNIQUE KEY uq_recipient_label (recipient, label)
      ) CHARACTER SET utf8mb4`);
  })().catch((err) => {
    tablesReady = null; // retry next time (e.g. MySQL was offline)
    throw err;
  });
  return tablesReady;
}

interface DraftRow {
  id: string;
  user_id: string;
  kind: EmailKind;
  recipient: string;
  subject: string;
  html: string;
  text_body: string;
  content_hash: string;
  status: DraftStatus;
  listing_ids: unknown;
  saved_search_id: number | null;
  created_at: Date;
  expires_at: Date;
  sent_at: Date | null;
  message_id: string | null;
  transport: string | null;
  error: string | null;
  approval_token_hash: string | null;
  approval_requested_at: Date | null;
}

const jsonArray = (v: unknown): string[] => {
  const parsed = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(parsed) ? parsed.map(String) : [];
};

function fromRow(r: DraftRow): EmailDraft {
  const d: EmailDraft = {
    id: r.id,
    userId: r.user_id,
    kind: r.kind,
    to: r.recipient,
    subject: r.subject,
    html: r.html,
    text: r.text_body,
    contentHash: r.content_hash,
    status: r.status,
    createdAt: new Date(r.created_at),
    expiresAt: new Date(r.expires_at),
    sentAt: r.sent_at ? new Date(r.sent_at) : null,
    messageId: r.message_id,
    transport: r.transport,
    error: r.error,
    listingIds: jsonArray(r.listing_ids),
    savedSearchId: r.saved_search_id,
    approvalTokenHash: r.approval_token_hash ?? null,
    approvalRequestedAt: r.approval_requested_at ? new Date(r.approval_requested_at) : null,
  };
  return { ...d, status: effectiveStatus(d) };
}

export class MySqlDraftStore implements DraftStore {
  async insert(d: EmailDraft) {
    await ensureEmailTables();
    await query(
      `INSERT INTO email_drafts
         (id, user_id, kind, recipient, subject, html, text_body, content_hash, status, listing_ids, saved_search_id, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.id, d.userId, d.kind, d.to, d.subject, d.html, d.text, d.contentHash, d.status,
        JSON.stringify(d.listingIds ?? []), d.savedSearchId ?? null, d.createdAt, d.expiresAt],
    );
  }
  async get(id: string) {
    await ensureEmailTables();
    const rows = await query<DraftRow>("SELECT * FROM email_drafts WHERE id = ?", [id]);
    return rows[0] ? fromRow(rows[0]) : null;
  }
  async latestPending(userId: string) {
    await ensureEmailTables();
    const rows = await query<DraftRow>(
      `SELECT * FROM email_drafts WHERE user_id = ? AND status = 'pending_approval' AND expires_at > ?
        ORDER BY created_at DESC LIMIT 1`,
      [userId, new Date()],
    );
    return rows[0] ? fromRow(rows[0]) : null;
  }
  async setApproval(id: string, tokenHash: string, at: Date) {
    await ensureEmailTables();
    await query("UPDATE email_drafts SET approval_token_hash = ?, approval_requested_at = ? WHERE id = ? AND status = 'pending_approval'", [tokenHash, at, id]);
  }
  async clearApproval(id: string) {
    await ensureEmailTables();
    await query("UPDATE email_drafts SET approval_token_hash = NULL, approval_requested_at = NULL WHERE id = ?", [id]);
  }
  async claim(id: string, tokenHash: string) {
    await ensureEmailTables();
    const res = (await query(
      `UPDATE email_drafts SET status = 'sending', approval_token_hash = NULL
        WHERE id = ? AND status = 'pending_approval' AND expires_at > ? AND approval_token_hash = ?`,
      [id, new Date(), tokenHash],
    )) as unknown as { affectedRows?: number };
    return (res.affectedRows ?? 0) === 1;
  }
  async finish(id: string, patch: Parameters<DraftStore["finish"]>[1]) {
    await query(
      `UPDATE email_drafts SET status = ?, message_id = ?, transport = ?, error = ?,
              sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END
        WHERE id = ?`,
      [patch.status, patch.messageId ?? null, patch.transport ?? null, patch.error?.slice(0, 500) ?? null, patch.status, new Date(), id],
    );
  }
  async discard(id: string, userId: string) {
    await ensureEmailTables();
    const res = (await query(
      "UPDATE email_drafts SET status = 'discarded' WHERE id = ? AND user_id = ? AND status = 'pending_approval'",
      [id, userId],
    )) as unknown as { affectedRows?: number };
    return (res.affectedRows ?? 0) === 1;
  }
  async countSentSince(userId: string, since: Date) {
    await ensureEmailTables();
    const rows = await query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM email_drafts WHERE user_id = ? AND status = 'sent' AND sent_at >= ?",
      [userId, since],
    );
    return Number(rows[0]?.n ?? 0);
  }
}

interface SavedSearchRow {
  id: number;
  recipient: string;
  label: string;
  filters: unknown;
  sent_listing_ids: unknown;
  created_at: Date;
  last_alert_at: Date | null;
}

function savedFromRow(r: SavedSearchRow): SavedSearch {
  const filters = typeof r.filters === "string" ? JSON.parse(r.filters) : r.filters;
  return {
    id: Number(r.id),
    recipient: r.recipient,
    label: r.label,
    filters: (filters ?? {}) as Partial<PropertyFilters>,
    sentListingIds: jsonArray(r.sent_listing_ids),
    createdAt: new Date(r.created_at),
    lastAlertAt: r.last_alert_at ? new Date(r.last_alert_at) : null,
  };
}

export class MySqlSavedSearchStore implements SavedSearchStore {
  async save(recipient: string, label: string, filters: Partial<PropertyFilters>) {
    await ensureEmailTables();
    await query(
      `INSERT INTO saved_searches (recipient, label, filters, sent_listing_ids, created_at) VALUES (?, ?, ?, '[]', ?)
       ON DUPLICATE KEY UPDATE filters = VALUES(filters)`,
      [recipient, label.slice(0, 191), JSON.stringify(filters), new Date()],
    );
    const rows = await query<SavedSearchRow>("SELECT * FROM saved_searches WHERE recipient = ? AND label = ?", [recipient, label.slice(0, 191)]);
    return savedFromRow(rows[0]!);
  }
  async listFor(recipient: string) {
    await ensureEmailTables();
    const rows = await query<SavedSearchRow>("SELECT * FROM saved_searches WHERE recipient = ? ORDER BY id LIMIT 20", [recipient]);
    return rows.map(savedFromRow);
  }
  async markAlerted(id: number, listingIds: string[]) {
    const rows = await query<SavedSearchRow>("SELECT * FROM saved_searches WHERE id = ?", [id]);
    if (!rows[0]) return;
    const merged = [...new Set([...savedFromRow(rows[0]).sentListingIds, ...listingIds])].slice(-1000);
    await query("UPDATE saved_searches SET sent_listing_ids = ?, last_alert_at = ? WHERE id = ?", [JSON.stringify(merged), new Date(), id]);
  }
}
