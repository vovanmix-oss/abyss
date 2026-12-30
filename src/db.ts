import { Pool, PoolClient } from "pg";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "postgres",
  password: process.env.PGPASSWORD ?? "",
  database: process.env.PGDATABASE ?? "abyss",
  statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS ?? 15000),
});

export async function getPool(): Promise<Pool> {
  return pool;
}

export async function getClient(): Promise<PoolClient> {
  return pool.connect();
}

export async function initDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`CREATE EXTENSION IF NOT EXISTS vector;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS entities (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        payload JSONB,
        embedding vector(768),
        is_deleted BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS event_ledger (
        id SERIAL PRIMARY KEY,
        entity_id UUID NOT NULL REFERENCES entities(id),
        action VARCHAR(10) NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'DELETE')),
        previous_payload JSONB,
        timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_entities_payload
        ON entities USING GIN (payload jsonb_path_ops);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_entities_embedding
        ON entities USING hnsw (embedding vector_cosine_ops);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS embedding_cache (
        input_hash VARCHAR(64) PRIMARY KEY,
        embedding vector(768) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    console.log("Database initialized successfully.");
  } finally {
    client.release();
  }
}

export default pool;
