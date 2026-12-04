import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { KnowledgeDoc } from "./chunker.ts";

/**
 * Week 8 — the documents the RAG pipeline indexes.
 *
 *   knowledge/**\/*.md          glossary, schema reference, Trestle field docs, live schema
 *   docs/market_reports/*.md    Week 5 market summaries (npm run export:market)
 *
 * knowledge/raw/ holds downloaded originals (e.g. Trestle HTML) and is skipped;
 * convert them to Markdown first.
 *
 * A file may start with frontmatter giving its title and source:
 *   ---
 *   title: Real Estate Data Glossary
 *   source: where the content came from
 *   ---
 * Otherwise the title is the first "# " heading.
 */

export const KNOWLEDGE_DIRS = ["knowledge", "docs/market_reports"];
const SKIP_DIRS = new Set(["raw"]);

function listMarkdown(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : listMarkdown(path);
    return e.name.endsWith(".md") ? [path] : [];
  });
}

/** Parse optional frontmatter; returns metadata and the remaining Markdown. */
export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) meta[kv[1]!] = kv[2]!.trim();
  }
  return { meta, body: raw.slice(m[0].length) };
}

export function toKnowledgeDoc(id: string, raw: string): KnowledgeDoc {
  const { meta, body } = parseFrontmatter(raw);
  const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const isMarketReport = id.startsWith("docs/market_reports/");
  return {
    id,
    title: meta.title || h1 || id,
    source:
      meta.source ||
      (isMarketReport ? "Week 5 market summary generated from california_sold (npm run export:market)" : id),
    content: body,
  };
}

/** Load every knowledge document under `rootDir` (the repo root). */
export function loadKnowledgeDocs(rootDir: string): KnowledgeDoc[] {
  return KNOWLEDGE_DIRS.flatMap((d) => listMarkdown(join(rootDir, d)))
    .sort()
    .map((path) => toKnowledgeDoc(relative(rootDir, path).split("\\").join("/"), readFileSync(path, "utf8")));
}
