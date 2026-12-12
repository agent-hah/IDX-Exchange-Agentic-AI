/**
 * Week 8 — builds the RAG knowledge index.
 *
 *   npm run index:knowledge                 # (re)index everything that changed
 *   npm run index:knowledge -- --dry-run    # show documents and chunk counts, no API calls
 *   npm run index:knowledge -- --force      # re-embed every chunk
 *   npm run index:knowledge -- --no-live-schema   # skip regenerating knowledge/generated/live_schema.md
 *
 * Steps: write the live MySQL column list to knowledge/generated/live_schema.md,
 * load every document (src/agents/knowledge/sources.ts), chunk it, embed the
 * chunks that are new or changed, and delete chunks that no longer exist.
 * Run it from the repo root after editing anything under knowledge/ or after
 * npm run export:market.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { closeConnection, query } from "../db/connection.ts";
import { DailyQuotaError, embedDims, embedModel, embedBatch, estimateTokens } from "../embeddings/client.ts";
import { textHash } from "../embeddings/listingText.ts";
import { chunkDocument } from "../agents/knowledge/chunker.ts";
import { loadKnowledgeDocs } from "../agents/knowledge/sources.ts";
import {
  deleteChunksExcept,
  ensureKnowledgeTable,
  existingHashes,
  upsertChunks,
  type StoredChunk,
} from "../agents/knowledge/store.ts";

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const FORCE = args.has("--force");
const LIVE_SCHEMA = !args.has("--no-live-schema");
const BATCH = 50;

/** The real column list of both tables, straight from MySQL, as a knowledge document. */
async function writeLiveSchema(path: string) {
  const cols = await query<{ TABLE_NAME: string; COLUMN_NAME: string; COLUMN_TYPE: string }>(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('rets_property', 'california_sold')
      ORDER BY TABLE_NAME, ORDINAL_POSITION`,
  );
  const tables = ["california_sold", "rets_property"];
  const parts = [
    "---",
    "title: Live MySQL Schema",
    "source: Generated from the local MySQL database (information_schema) by npm run index:knowledge",
    "---",
    "",
    "# Live MySQL Schema",
    "",
    "The exact columns of the two MLS tables in the local idx_exchange database, in table order. For what each column means, see the IDX Exchange MLS Schema Reference and the Trestle field definitions.",
  ];
  for (const table of tables) {
    const list = cols.filter((c) => c.TABLE_NAME === table);
    if (list.length === 0) continue;
    parts.push(
      "",
      `## ${table} columns`,
      "",
      `${table} has ${list.length} columns: ${list.map((c) => `${c.COLUMN_NAME} (${c.COLUMN_TYPE})`).join(", ")}.`,
    );
  }
  mkdirSync(path.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(path, parts.join("\n") + "\n");
  console.log(`wrote ${path} (${cols.length} columns)`);
}

async function main() {
  if (LIVE_SCHEMA && !DRY_RUN) await writeLiveSchema("knowledge/generated/live_schema.md");

  const docs = loadKnowledgeDocs(process.cwd());
  if (docs.length === 0) {
    console.log("No documents found under knowledge/ or docs/market_reports/. Run this from the repo root.");
    return;
  }

  const all: StoredChunk[] = [];
  for (const doc of docs) {
    const chunks = chunkDocument(doc);
    console.log(`${doc.id}: ${chunks.length} chunks  (${doc.title})`);
    for (const c of chunks) {
      all.push({
        chunkId: `${doc.id}#${c.index}`,
        docId: doc.id,
        docTitle: doc.title,
        source: doc.source,
        heading: c.heading,
        chunkText: c.text,
        sectionText: c.sectionText,
        textHash: textHash(`${c.heading}\n${c.text}`),
      });
    }
  }
  const tokens = all.reduce((n, c) => n + estimateTokens(`${c.heading} ${c.chunkText}`), 0);
  console.log(`\n${docs.length} documents, ${all.length} chunks, ~${tokens.toLocaleString()} tokens to embed (${embedModel()}, ${embedDims()} dims)`);
  if (DRY_RUN) return;

  await ensureKnowledgeTable();
  const existing = FORCE ? new Map<string, string>() : await existingHashes(embedModel(), embedDims());
  const todo = all.filter((c) => existing.get(c.chunkId) !== c.textHash);
  console.log(`${all.length - todo.length} unchanged, ${todo.length} to embed`);

  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    // The heading path is the title: "Real Estate Data Glossary › Market timing and pace › Days on Market (DOM)".
    const { vectors } = await embedBatch(
      batch.map((c) => ({ title: c.heading, text: c.chunkText })),
      "document",
    );
    await upsertChunks(embedModel(), embedDims(), batch.map((c, j) => ({ ...c, vector: vectors[j]! })));
    console.log(`  embedded ${Math.min(i + BATCH, todo.length)}/${todo.length}`);
  }

  const removed = await deleteChunksExcept(all.map((c) => c.chunkId), embedModel(), embedDims());
  console.log(`done: ${all.length} chunks indexed${removed ? `, ${removed} stale chunks removed` : ""}`);
}

main()
  .catch((err) => {
    if (err instanceof DailyQuotaError) console.error(err.message);
    else console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeConnection());
