import { Router, Request, Response } from "express";
import { clearEmbeddingCache } from "../embedding-cache.js";
import { clearResponseCache, getResponseCacheStats } from "../response-cache.js";
import type { ErrorResponse } from "../types.js";

const router = Router();

router.delete("/embeddings", async (_req: Request, res: Response<{ message: string; deleted: number } | ErrorResponse>) => {
  try {
    const result = await clearEmbeddingCache();
    res.json({ message: "Embedding cache cleared.", deleted: result.deleted });
  } catch (err) {
    console.error("DELETE /cache/embeddings error:", err);
    res.status(500).json({ error: "Internal server error." });
  }
});

router.delete("/responses", (_req: Request, res: Response<{ message: string; deleted: number }>) => {
  const result = clearResponseCache();
  res.json({ message: "Response cache cleared.", deleted: result.deleted });
});

router.get("/stats", (_req: Request, res: Response) => {
  const responseStats = getResponseCacheStats();
  res.json({
    embeddings: {
      description: "Persistent embedding cache stored in PostgreSQL. Entries never expire. Use DELETE /cache/embeddings to clear when changing the embedding model.",
    },
    responses: {
      size: responseStats.size,
      ttlHours: responseStats.ttlHours,
      description: `In-memory response cache. Entries expire after ${responseStats.ttlHours} hour(s). Configurable via RESPONSE_CACHE_TTL_HOURS env var.`,
    },
  });
});

export default router;
