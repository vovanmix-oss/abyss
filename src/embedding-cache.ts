import { createHash } from "crypto";
import pool from "./db.js";
import { generateEmbedding } from "./embeddings.js";

export const MAX_EMBEDDING_CACHE_TEXT_CHARS = 32_768;
const DEFAULT_MAX_EMBEDDING_CACHE_ROWS = 50_000;
const EMBEDDING_CACHE_PRUNE_INTERVAL = 100;
let insertsSincePrune = 0;

function getMaxEmbeddingCacheRows(): number {
  const parsed = Number(process.env.EMBEDDING_CACHE_MAX_ROWS ?? DEFAULT_MAX_EMBEDDING_CACHE_ROWS);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_EMBEDDING_CACHE_ROWS;
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export async function pruneEmbeddingCache(maxRows = getMaxEmbeddingCacheRows()): Promise<number> {
  const result = await pool.query(
    `DELETE FROM embedding_cache
     WHERE input_hash IN (
       SELECT input_hash
       FROM embedding_cache
       ORDER BY created_at DESC
       OFFSET $1
     )`,
    [maxRows]
  );
  return result.rowCount ?? 0;
}

export async function getCachedEmbedding(text: string): Promise<number[] | null> {
  if (text.length > MAX_EMBEDDING_CACHE_TEXT_CHARS) return null;
  const hash = hashText(text);
  const result = await pool.query<{ embedding: string }>(
    `SELECT embedding::text FROM embedding_cache WHERE input_hash = $1`,
    [hash]
  );
  if (result.rows.length === 0) return null;
  // pgvector returns vector columns as "[0.1,0.2,...]" strings
  const raw = result.rows[0].embedding;
  return raw.slice(1, -1).split(",").map(Number);
}

export async function setCachedEmbedding(text: string, embedding: number[]): Promise<void> {
  if (text.length > MAX_EMBEDDING_CACHE_TEXT_CHARS) return;
  if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every(Number.isFinite)) {
    throw new Error("Embedding vector must be a non-empty array of finite numbers.");
  }
  const hash = hashText(text);
  const vectorLiteral = `[${embedding.join(",")}]`;
  await pool.query(
    `INSERT INTO embedding_cache (input_hash, embedding)
     VALUES ($1, $2::vector)
     ON CONFLICT (input_hash) DO NOTHING`,
    [hash, vectorLiteral]
  );
  insertsSincePrune += 1;
  if (insertsSincePrune >= EMBEDDING_CACHE_PRUNE_INTERVAL) {
    insertsSincePrune = 0;
    void pruneEmbeddingCache().catch((err) => {
      console.error("Embedding cache prune error:", err);
    });
  }
}

export async function clearEmbeddingCache(): Promise<{ deleted: number }> {
  const result = await pool.query(`DELETE FROM embedding_cache`);
  insertsSincePrune = 0;
  return { deleted: result.rowCount ?? 0 };
}

export async function generateEmbeddingCached(payload: unknown): Promise<number[]> {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);

  const cached = await getCachedEmbedding(text);
  if (cached !== null) {
    return cached;
  }

  const embedding = await generateEmbedding(payload);
  await setCachedEmbedding(text, embedding);
  return embedding;
}
