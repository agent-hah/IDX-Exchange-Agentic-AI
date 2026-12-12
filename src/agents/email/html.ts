/**
 * Week 11 — small, safe HTML building blocks for the email templates.
 *
 * Every value that comes from the database (addresses, remarks, agent names)
 * goes through esc(), and every link or image through safeUrl(), so listing
 * data can't inject markup or scripts into an email. Styles are inline because
 * Gmail strips <style> blocks in many clients.
 */

export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** http(s) URLs only; anything else (javascript:, data:, relative) becomes null. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Photo URLs from rets_property.L_Photos, whatever shape the feed used:
 * a JSON array of URLs, a JSON array of objects (url / MediaURL / uri), or
 * URLs separated by commas, spaces, pipes or newlines.
 */
export function parsePhotoUrls(raw: unknown, max = 3): string[] {
  if (raw === null || raw === undefined) return [];
  let items: unknown[] = [];
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (typeof text === "string" && (text.startsWith("[") || text.startsWith("{"))) {
    try {
      const parsed = JSON.parse(text);
      items = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      items = text.split(/[\s,|;]+/);
    }
  } else if (Array.isArray(text)) {
    items = text;
  } else if (typeof text === "string") {
    items = text.split(/[\s,|;]+/);
  }
  const urls = items
    .map((it) =>
      typeof it === "string"
        ? it
        : it && typeof it === "object"
          ? ((it as Record<string, unknown>).MediaURL ?? (it as Record<string, unknown>).url ?? (it as Record<string, unknown>).uri ?? (it as Record<string, unknown>).URL)
          : null,
    )
    .map(safeUrl)
    .filter((u): u is string => Boolean(u));
  return [...new Set(urls)].slice(0, max);
}

const FONT = "font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif";

export function layout(o: { title: string; subtitle?: string; body: string; footer: string }): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;${FONT};color:#1f2933">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px">
<tr><td style="padding:24px 28px 8px 28px">
<div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#52606d">IDX Exchange</div>
<h1 style="margin:6px 0 4px 0;font-size:22px;line-height:1.3">${esc(o.title)}</h1>
${o.subtitle ? `<div style="font-size:14px;color:#52606d">${esc(o.subtitle)}</div>` : ""}
</td></tr>
<tr><td style="padding:8px 28px 24px 28px;font-size:15px;line-height:1.5">${o.body}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e4e7eb;font-size:12px;color:#7b8794">${o.footer}</td></tr>
</table></td></tr></table></body></html>`;
}

export function heading(text: string): string {
  return `<h2 style="margin:22px 0 8px 0;font-size:17px">${esc(text)}</h2>`;
}

export function paragraph(text: string): string {
  return `<p style="margin:8px 0">${esc(text)}</p>`;
}

/** Two-column label/value table (values are escaped). */
export function statTable(rows: [string, string][]): string {
  const tr = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 10px;border-bottom:1px solid #eef0f3;color:#52606d">${esc(k)}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef0f3;text-align:right;font-weight:600">${esc(v)}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">${tr}</table>`;
}

/** A data table with a header row (cells are escaped). */
export function dataTable(header: string[], rows: string[][]): string {
  const th = header.map((h) => `<th style="padding:6px 8px;text-align:left;border-bottom:2px solid #e4e7eb;font-size:12px;color:#52606d">${esc(h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((c) => `<td style="padding:6px 8px;border-bottom:1px solid #eef0f3;font-size:13px">${esc(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${th}</tr>${body}</table>`;
}

/** A listing card: optional photo, bold title, detail lines. */
export function card(o: { title: string; lines: string[]; photo?: string | null | undefined; badge?: string | undefined }): string {
  const img = o.photo ? safeUrl(o.photo) : null;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;border:1px solid #e4e7eb;border-radius:6px">
<tr>${img ? `<td width="140" style="padding:10px;vertical-align:top"><img src="${esc(img)}" width="130" alt="" style="display:block;border-radius:4px;max-width:130px"></td>` : ""}
<td style="padding:10px 12px;vertical-align:top">
<div style="font-weight:700;font-size:15px">${esc(o.title)}${o.badge ? ` <span style="font-weight:600;font-size:12px;color:#0b6e4f">${esc(o.badge)}</span>` : ""}</div>
${o.lines.map((l) => `<div style="font-size:13px;color:#3e4c59;margin-top:2px">${esc(l)}</div>`).join("")}
</td></tr></table>`;
}

export function photoStrip(urls: string[]): string {
  const safe = urls.map(safeUrl).filter((u): u is string => Boolean(u));
  if (safe.length === 0) return "";
  return `<table role="presentation" cellpadding="0" cellspacing="0"><tr>${safe
    .map((u) => `<td style="padding:0 6px 6px 0"><img src="${esc(u)}" width="180" alt="" style="display:block;border-radius:4px;max-width:180px"></td>`)
    .join("")}</tr></table>`;
}

export const STANDARD_FOOTER =
  "Prepared by the IDX Exchange assistant from MLS data (rets_property, california_sold). " +
  "You approved this email before it was sent. Market data, not financial advice.";
