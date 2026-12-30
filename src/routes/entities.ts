import { Router, Request, Response } from "express";
import pool from "../db.js";
import { generateEmbeddingCached } from "../embedding-cache.js";
import { clearResponseCache, responseCacheMiddleware } from "../response-cache.js";
import type {
  CreateEntityRequest,
  CreateEntityResponse,
  UpdateEntityRequest,
  EntityRow,
  ErrorResponse,
} from "../types.js";

const router = Router();

router.post("/", async (req: Request<unknown, CreateEntityResponse | ErrorResponse, CreateEntityRequest>, res: Response) => {
  const { payload } = (req.body ?? {}) as Partial<CreateEntityRequest>;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    res.status(400).json({ error: "Request body must include a JSON 'payload' object." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const embedding = await generateEmbeddingCached(payload);
    const vectorLiteral = `[${embedding.join(",")}]`;

    const insertResult = await client.query<{ id: string }>(
      `INSERT INTO entities (payload, embedding) VALUES ($1, $2::vector) RETURNING id`,
      [JSON.stringify(payload), vectorLiteral]
    );
    const entityId = insertResult.rows[0].id;

    await client.query(
      `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'CREATE', NULL)`,
      [entityId]
    );

    await client.query("COMMIT");
    clearResponseCache();
    res.status(201).json({ id: entityId, payload });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /entities error:", err);
    res.status(500).json({ error: "Internal server error." });
  } finally {
    client.release();
  }
});

router.get("/:id", responseCacheMiddleware, async (req: Request<{ id: string }>, res: Response) => {
  const { id } = req.params;
  try {
    const result = await pool.query<EntityRow>(
      `SELECT id, payload FROM entities WHERE id = $1 AND is_deleted = false`,
      [id]
    );
    if (result.rows.length === 0) {
      res.status(404).json({ error: "Entity not found." });
      return;
    }
    res.json(result.rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === "22P02") {
      res.status(400).json({ error: "Invalid entity ID." });
      return;
    }
    console.error("GET /entities/:id error:", err);
    res.status(500).json({ error: "Internal server error." });
  }
});

router.put("/:id", async (req: Request<{ id: string }, unknown, UpdateEntityRequest>, res: Response) => {
  const { id } = req.params;
  const { payload } = (req.body ?? {}) as Partial<UpdateEntityRequest>;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    res.status(400).json({ error: "Request body must include a JSON 'payload' object." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const current = await client.query<EntityRow>(
      `SELECT payload FROM entities WHERE id = $1 AND is_deleted = false FOR UPDATE`,
      [id]
    );
    if (current.rows.length === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Entity not found." });
      return;
    }
    const previousPayload = current.rows[0].payload;

    await client.query(
      `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'UPDATE', $2)`,
      [id, JSON.stringify(previousPayload)]
    );

    const embedding = await generateEmbeddingCached(payload);
    const vectorLiteral = `[${embedding.join(",")}]`;

    await client.query(
      `UPDATE entities SET payload = $1, embedding = $2::vector WHERE id = $3`,
      [JSON.stringify(payload), vectorLiteral, id]
    );

    await client.query("COMMIT");
    clearResponseCache();
    res.json({ id, payload });
  } catch (err) {
    await client.query("ROLLBACK");
    if ((err as { code?: string })?.code === "22P02") {
      res.status(400).json({ error: "Invalid entity ID." });
      return;
    }
    console.error("PUT /entities/:id error:", err);
    res.status(500).json({ error: "Internal server error." });
  } finally {
    client.release();
  }
});

router.delete("/:id", async (req: Request<{ id: string }>, res: Response) => {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const current = await client.query<EntityRow>(
      `SELECT payload FROM entities WHERE id = $1 AND is_deleted = false FOR UPDATE`,
      [id]
    );
    if (current.rows.length === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Entity not found." });
      return;
    }
    const currentPayload = current.rows[0].payload;

    await client.query(
      `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'DELETE', $2)`,
      [id, JSON.stringify(currentPayload)]
    );

    await client.query(
      `UPDATE entities SET is_deleted = true WHERE id = $1`,
      [id]
    );

    await client.query("COMMIT");
    clearResponseCache();
    res.json({ message: "Entity deleted.", id });
  } catch (err) {
    await client.query("ROLLBACK");
    if ((err as { code?: string })?.code === "22P02") {
      res.status(400).json({ error: "Invalid entity ID." });
      return;
    }
    console.error("DELETE /entities/:id error:", err);
    res.status(500).json({ error: "Internal server error." });
  } finally {
    client.release();
  }
});

export default router;
