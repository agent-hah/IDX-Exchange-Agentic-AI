import { query } from "../../db/connection.ts";
import { migratePrimaryKey } from "../../embeddings/store.ts";
import { fromBlob, toBlob } from "../../embeddings/vectorMath.ts";

/**
 * Week 8 — knowledge chunks and their embeddings, in MySQL.
 *
 * Same storage idea as Week 6's listing_embeddings (float32 BLOBs), plus the
 * chunk text, its full section and where it came from. The corpus is small
 * (hundreds of chunks), so search loads it all into memory and keeps it
 * there until the table changes (e.g. after npm run index:knowledge).
 */

export async function ensureKnowledgeTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS knowledge_chunks (
      chunk_id     VARCHAR(191) NOT NULL,
      doc_id       VARCHAR(191) NOT NULL,
      doc_title    VARCHAR(255) NOT NULL,
      source       VARCHAR(500) NOT NULL,
      heading      VARCHAR(500) NOT NULL,
      chunk_text   TEXT         NOT NULL,
      section_text MEDIUMTEXT   NOT NULL,
      text_hash    CHAR(40)     NOT NULL,
      model        VARCHAR(64)  NOT NULL,
      dims         SMALLINT     NOT NULL,
      embedding    MEDIUMBLOB   NOT NULL,
      updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (chunk_id, model, dims),
      KEY idx_doc (doc_id)
    ) CHARACTER SET utf8mb4`);
  await migratePrimaryKey("knowledge_chunks", ["chunk_id", "model", "dims"]);
}

export interface StoredChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  source: string;
  heading: string;
  chunkText: string;
  sectionText: string;
  textHash: string;
}

/** chunk_id → text_hash for the current model, to skip unchanged chunks. */
export async function existingHashes(model: string, dims: number): Promise<Map<string, string>> {
  const rows = await query<{ chunk_id: string; text_hash: string }>(
    "SELECT chunk_id, text_hash FROM knowledge_chunks WHERE model = ? AND dims = ?",
    [model, dims],
  );
  return new Map(rows.map((r) => [r.chunk_id, r.text_hash]));
}

export async function upsertChunks(
  model: string,
  dims: number,
  rows: (StoredChunk & { vector: Float32Array })[],
) {
  if (rows.length === 0) return;
  const placeholders = rows.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
  const params = rows.flatMap((r) => [
    r.chunkId, r.docId, r.docTitle, r.source, r.heading, r.chunkText, r.sectionText,
    r.textHash, model, dims, toBlob(r.vector),
  ]);
  await query(
    `INSERT INTO knowledge_chunks
       (chunk_id, doc_id, doc_title, source, heading, chunk_text, section_text, text_hash, model, dims, embedding)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE doc_id = VALUES(doc_id), doc_title = VALUES(doc_title), source = VALUES(source),
       heading = VALUES(heading), chunk_text = VALUES(chunk_text), section_text = VALUES(section_text),
       text_hash = VALUES(text_hash), embedding = VALUES(embedding)`,
    params,
  );
}

/**
 * Remove this model's chunks that no longer exist (deleted files, shorter
 * documents). Chunks embedded with other models are kept, so switching
 * EMBED_PROVIDER back finds them again.
 */
export async function deleteChunksExcept(keepIds: string[], model: string, dims: number): Promise<number> {
  const rows = await query<{ chunk_id: string }>(
    "SELECT chunk_id FROM knowledge_chunks WHERE model = ? AND dims = ?",
    [model, dims],
  );
  const keep = new Set(keepIds);
  const stale = rows.filter((r) => !keep.has(r.chunk_id)).map((r) => r.chunk_id);
  for (let i = 0; i < stale.length; i += 200) {
    const batch = stale.slice(i, i + 200);
    await query(
      `DELETE FROM knowledge_chunks WHERE model = ? AND dims = ? AND chunk_id IN (${batch.map(() => "?").join(", ")})`,
      [model, dims, ...batch],
    );
  }
  return stale.length;
}

export interface KnowledgeIndex {
  chunks: StoredChunk[];
  vectors: Float32Array[]; // vectors[i] belongs to chunks[i]
  version: string; // changes whenever the table changes
}

let cached: KnowledgeIndex | null = null;

async function tableVersion(model: string, dims: number): Promise<string> {
  const rows = await query<{ n: unknown; latest: unknown }>(
    "SELECT COUNT(*) AS n, MAX(updated_at) AS latest FROM knowledge_chunks WHERE model = ? AND dims = ?",
    [model, dims],
  );
  return `${model}:${dims}:${rows[0]?.n}:${String(rows[0]?.latest ?? "")}`;
}

/**
 * All chunks for the current model, cached in memory. A cheap COUNT/MAX query
 * on each call reloads the cache when the indexer has changed the table.
 * Returns an empty index if the table doesn't exist yet.
 */
export async function loadKnowledgeIndex(model: string, dims: number): Promise<KnowledgeIndex> {
  let version: string;
  try {
    version = await tableVersion(model, dims);
  } catch (err: any) {
    if (/doesn't exist|no such table/i.test(String(err?.message))) return { chunks: [], vectors: [], version: "missing" };
    throw err;
  }
  if (cached?.version === version) return cached;

  const rows = await query<any>(
    `SELECT chunk_id, doc_id, doc_title, source, heading, chunk_text, section_text, text_hash, embedding
       FROM knowledge_chunks WHERE model = ? AND dims = ? ORDER BY chunk_id`,
    [model, dims],
  );
  cached = {
    version,
    chunks: rows.map((r) => ({
      chunkId: r.chunk_id,
      docId: r.doc_id,
      docTitle: r.doc_title,
      source: r.source,
      heading: r.heading,
      chunkText: r.chunk_text,
      sectionText: r.section_text,
      textHash: r.text_hash,
    })),
    vectors: rows.map((r) => fromBlob(r.embedding)),
  };
  return cached;
}
