import { Router, Request, Response } from "express";
import pool from "../db.js";
import { generateEmbeddingCached } from "../embedding-cache.js";
import { responseCacheMiddleware } from "../response-cache.js";
import type {
  ExactSearchRequest,
  SemanticSearchRequest,
  SearchResult,
  ErrorResponse,
} from "../types.js";

const router = Router();
const MAX_SEARCH_TEXT_CHARS = 32_768;

router.post("/exact", responseCacheMiddleware, async (req: Request<unknown, SearchResult[] | ErrorResponse, ExactSearchRequest>, res: Response) => {
  const { criteria, text, limit } = (req.body ?? {}) as Partial<ExactSearchRequest>;
  const hasCriteria =
    Boolean(criteria) &&
    typeof criteria === "object" &&
    !Array.isArray(criteria) &&
    Object.keys(criteria).length > 0;
  const hasText = typeof text === "string" && text.length > 0;

  if (!hasCriteria && !hasText) {
    res.status(400).json({ error: "Provide 'criteria' (object) and/or 'text' (string) for search." });
    return;
  }

  if (hasText && text.length > MAX_SEARCH_TEXT_CHARS) {
    res.status(400).json({ error: `'text' must not exceed ${MAX_SEARCH_TEXT_CHARS} characters.` });
    return;
  }

  const resultLimit =
    typeof limit === "number" && Number.isFinite(limit) && limit > 0
      ? Math.min(Math.floor(limit), 100)
      : 100;

  try {
    const conditions: string[] = ["is_deleted = false"];
    const params: unknown[] = [];
    let paramIdx = 1;

    if (hasCriteria) {
      conditions.push(`payload @> $${paramIdx}::jsonb`);
      params.push(JSON.stringify(criteria));
      paramIdx++;
    }

    if (hasText) {
      const escapedText = text.replace(/[\\%_]/g, "\\$&");
      conditions.push(`payload::text ILIKE $${paramIdx} ESCAPE '\\'`);
      params.push(`%${escapedText}%`);
      paramIdx++;
    }

    params.push(resultLimit);
    const sql = `SELECT id, payload FROM entities WHERE ${conditions.join(" AND ")} LIMIT $${paramIdx}`;
    const result = await pool.query<SearchResult>(sql, params);
    res.json(result.rows);
  } catch (err) {
    console.error("POST /search/exact error:", err);
    res.status(500).json({ error: "Internal server error." });
  }
});

router.post("/semantic", responseCacheMiddleware, async (req: Request<unknown, SearchResult[] | ErrorResponse, SemanticSearchRequest>, res: Response) => {
  const { query, limit } = (req.body ?? {}) as Partial<SemanticSearchRequest>;
  if (!query || typeof query !== "string") {
    res.status(400).json({ error: "'query' must be a non-empty string." });
    return;
  }
  if (query.length > MAX_SEARCH_TEXT_CHARS) {
    res.status(400).json({ error: `'query' must not exceed ${MAX_SEARCH_TEXT_CHARS} characters.` });
    return;
  }
  const resultLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 100) : 10;

  try {
    const embedding = await generateEmbeddingCached(query);
    const vectorLiteral = `[${embedding.join(",")}]`;

    const result = await pool.query<SearchResult & { distance: number }>(
      `SELECT id, payload, (embedding <-> $1::vector) AS distance
       FROM entities
       WHERE is_deleted = false AND embedding IS NOT NULL
       ORDER BY embedding <-> $1::vector
       LIMIT $2`,
      [vectorLiteral, resultLimit]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("POST /search/semantic error:", err);
    res.status(500).json({ error: "Internal server error." });
  }
});

export default router;
