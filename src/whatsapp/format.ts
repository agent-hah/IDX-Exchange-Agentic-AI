import { fmtInt, fmtPrice, typeLabel } from "../utils/format.ts";

/**
 * Week 10 — make agent replies render cleanly in WhatsApp.
 *
 * WhatsApp supports *bold*, _italic_, ~strike~ and `code`, but not Markdown
 * headings, **double-asterisk bold**, tables, [link](url) syntax or "---"
 * rules: those arrive as literal characters. OpenClaw converts the model's own
 * Markdown, but text our agents produce (knowledge passages with tables,
 * cards with separators) can reach the chat as is, so every reply goes
 * through formatForWhatsApp() first.
 */

export const WHATSAPP_MAX_CHARS = 3500; // under OpenClaw's 4,000-char chunk limit, so one reply is one message

/** A Markdown table → one bullet per row: "• *first cell*: other cells". */
function tableToBullets(rows: string[]): string[] {
  const cells = (row: string) =>
    row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const isDivider = (row: string) => /^\s*\|?[\s|:-]+\|?\s*$/.test(row);
  const body = rows.length > 1 && isDivider(rows[1]!) ? rows.slice(2) : rows; // drop the header row
  return body
    .filter((r) => !isDivider(r))
    .map((r) => {
      const [first = "", ...rest] = cells(r).filter(Boolean);
      return rest.length ? `• *${first}*: ${rest.join(" · ")}` : `• ${first}`;
    });
}

/** Convert Markdown leftovers to WhatsApp formatting. */
export function formatForWhatsApp(text: string): string {
  const out: string[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const table: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) table.push(lines[i++]!);
      i--;
      out.push(...tableToBullets(table));
      continue;
    }
    out.push(
      line
        .replace(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/, "*$1*") // heading → bold line
        .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/, "") // horizontal rule → blank line
        .replace(/\*\*(.+?)\*\*/g, "*$1*") // **bold** → *bold*
        .replace(/__(.+?)__/g, "_$1_") // __italic__ → _italic_
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)"), // [text](url) → text (url)
    );
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Anything in `text` that WhatsApp can't render, or that won't fit one
 * message. Empty means the reply is safe to send. Used by the tests.
 */
export function whatsAppIssues(text: string, max = WHATSAPP_MAX_CHARS): string[] {
  const issues: string[] = [];
  if (/^\s*\|.*\|\s*$/m.test(text)) issues.push("Markdown table row");
  if (/^\s*#{1,6}\s/m.test(text)) issues.push("Markdown heading");
  if (/\*\*[^*]+\*\*/.test(text)) issues.push("**double-asterisk** bold");
  if (/\[[^\]]+\]\(https?:/.test(text)) issues.push("[text](url) link");
  if (/^\s*-{3,}\s*$/m.test(text)) issues.push("--- rule");
  if (text.length > max) issues.push(`${text.length} chars (max ${max})`);
  return issues;
}

/**
 * For text that reaches WhatsApp through OpenClaw's model (the plugin's tools).
 * OpenClaw converts the model's reply from Markdown to WhatsApp formatting, and
 * in Markdown *text* is italic, so a WhatsApp-style *bold* would arrive as
 * _italic_. Writing it as **bold** makes OpenClaw's conversion produce *bold*.
 */
export function forOpenClawMarkdown(text: string): string {
  return text.replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![*\w])/g, "$1**$2**");
}

/**
 * Keep a reply to one WhatsApp message and say so when shortened. Cuts at a
 * paragraph break, else at a line break (a long bullet list has no blank
 * lines), so a cut never leaves half a line or an unclosed *bold*.
 */
export function fitForWhatsApp(text: string, max = WHATSAPP_MAX_CHARS): string {
  if (text.length <= max) return text;
  const note = "\n\n_(shortened to fit WhatsApp; ask me for more detail)_";
  const room = max - note.length;
  const paragraph = text.lastIndexOf("\n\n", room);
  const line = text.lastIndexOf("\n", room);
  const cut = paragraph > room / 2 ? paragraph : line > room / 2 ? line : room;
  return text.slice(0, cut).trimEnd() + note;
}

export interface CardListing {
  L_Address: string;
  L_City: string;
  price: number | string;
  beds?: number | string | null;
  baths?: number | string | null;
  sqft?: number | string | null;
  type?: string | null;
  DaysOnMarket?: number | string | null;
  PhotoCount?: number | string | null;
}

/** The handbook's WhatsApp listing card: 🏠 address, 💰 price | 🛏 beds/baths | 📐 sqft, 📅 days on market. */
export function listingCard(l: CardListing, position?: number): string {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const beds = num(l.beds);
  const baths = num(l.baths);
  const sqft = num(l.sqft);
  const dom = num(l.DaysOnMarket);
  const photos = num(l.PhotoCount);
  return [
    `🏠 ${position ? `${position}. ` : ""}*${l.L_Address}, ${l.L_City}*`,
    [
      `💰 ${fmtPrice(l.price)}`,
      `🛏 ${beds ?? "?"}bd/${baths ?? "?"}ba`,
      sqft ? `📐 ${fmtInt(sqft)} sqft` : null,
      l.type ? typeLabel(l.type) : null,
    ]
      .filter(Boolean)
      .join(" | "),
    [dom !== null ? `📅 ${dom} ${dom === 1 ? "day" : "days"} on market` : null, photos ? `📸 ${photos} photos` : null]
      .filter(Boolean)
      .join(" · "),
  ]
    .filter(Boolean)
    .join("\n");
}
