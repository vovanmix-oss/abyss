import { Router, Request, Response } from "express";
import pool from "../db.js";
import { generateEmbeddingCached } from "../embedding-cache.js";
import { clearResponseCache } from "../response-cache.js";
import type { LedgerRow, RevertResponse, ErrorResponse } from "../types.js";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  const rawLimit = Number(req.query?.limit ?? 200);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 200;

  try {
    const result = await pool.query<LedgerRow>(
      `SELECT id, entity_id, action, previous_payload, timestamp
       FROM event_ledger ORDER BY timestamp ASC, id ASC LIMIT $1`,
      [limit]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("GET /ledger error:", err);
    res.status(500).json({ error: "Internal server error." });
  }
});

router.post("/:ledger_id", async (req: Request<{ ledger_id: string }>, res: Response<RevertResponse | ErrorResponse>) => {
  if (!/^\d+$/.test(req.params.ledger_id)) {
    res.status(400).json({ error: "Invalid ledger ID." });
    return;
  }
  const ledgerId = Number.parseInt(req.params.ledger_id, 10);
  if (!Number.isSafeInteger(ledgerId) || ledgerId < 1 || ledgerId > 2_147_483_647) {
    res.status(400).json({ error: "Invalid ledger ID." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const ledgerResult = await client.query<LedgerRow>(
      `SELECT id, entity_id, action, previous_payload FROM event_ledger WHERE id = $1`,
      [ledgerId]
    );
    if (ledgerResult.rows.length === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Ledger entry not found." });
      return;
    }

    const entry = ledgerResult.rows[0];
    const { entity_id, action, previous_payload } = entry;

    if (action === "UPDATE") {
      if (!previous_payload) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "No previous payload to restore." });
        return;
      }

      const currentResult = await client.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM entities WHERE id = $1 FOR UPDATE`,
        [entity_id]
      );
      if (currentResult.rows.length === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Entity not found." });
        return;
      }
      const currentPayload = currentResult.rows[0]?.payload ?? null;

      const embedding = await generateEmbeddingCached(previous_payload);
      const vectorLiteral = `[${embedding.join(",")}]`;

      await client.query(
        `UPDATE entities SET payload = $1, embedding = $2::vector WHERE id = $3`,
        [JSON.stringify(previous_payload), vectorLiteral, entity_id]
      );

      await client.query(
        `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'UPDATE', $2)`,
        [entity_id, currentPayload ? JSON.stringify(currentPayload) : null]
      );
    } else if (action === "DELETE") {
      const existing = await client.query(
        `SELECT id FROM entities WHERE id = $1 FOR UPDATE`,
        [entity_id]
      );
      if (existing.rows.length === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Entity not found." });
        return;
      }
      await client.query(
        `UPDATE entities SET is_deleted = false WHERE id = $1`,
        [entity_id]
      );

      await client.query(
        `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'CREATE', NULL)`,
        [entity_id]
      );
    } else if (action === "CREATE") {
      const currentResult = await client.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM entities WHERE id = $1 FOR UPDATE`,
        [entity_id]
      );
      if (currentResult.rows.length === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Entity not found." });
        return;
      }
      const currentPayload = currentResult.rows[0]?.payload ?? null;

      await client.query(
        `UPDATE entities SET is_deleted = true WHERE id = $1`,
        [entity_id]
      );

      await client.query(
        `INSERT INTO event_ledger (entity_id, action, previous_payload) VALUES ($1, 'DELETE', $2)`,
        [entity_id, currentPayload ? JSON.stringify(currentPayload) : null]
      );
    }

    await client.query("COMMIT");
    clearResponseCache();
    res.json({ message: `Reverted ${action} action on entity ${entity_id}.`, entity_id });
  } catch (err) {
    await client.query("ROLLBACK");
    const code = (err as { code?: string })?.code;
    if (code === "22P02" || code === "22003") {
      res.status(400).json({ error: "Invalid ledger ID." });
      return;
    }
    console.error("POST /revert/:ledger_id error:", err);
    res.status(500).json({ error: "Internal server error." });
  } finally {
    client.release();
  }
});

export default router;
