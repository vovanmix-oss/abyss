import { describe, it, expect, vi, beforeEach } from "vitest";

const mockClientQuery = vi.fn().mockResolvedValue({ rows: [] });
const mockClientRelease = vi.fn();

vi.mock("pg", () => {
  function FakePool() {
    // no-op constructor
  }
  FakePool.prototype.connect = vi.fn().mockResolvedValue({
    query: mockClientQuery,
    release: mockClientRelease,
  });
  FakePool.prototype.query = vi.fn();

  return { Pool: FakePool };
});

describe("initDatabase", () => {
  beforeEach(() => {
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
  });

  it("should execute all DDL statements in order", async () => {
    const { initDatabase } = await import("../src/db.js");
    await initDatabase();

    const calls = mockClientQuery.mock.calls.map(
      (c: unknown[]) => (c[0] as string).trim()
    );

    expect(calls.length).toBe(6);
    expect(calls[0]).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(calls[1]).toContain("CREATE TABLE IF NOT EXISTS entities");
    expect(calls[1]).toContain("gen_random_uuid()");
    expect(calls[1]).toContain("JSONB");
    expect(calls[1]).toContain("vector(768)");
    expect(calls[1]).toContain("is_deleted BOOLEAN");
    expect(calls[2]).toContain("CREATE TABLE IF NOT EXISTS event_ledger");
    expect(calls[2]).toContain("REFERENCES entities(id)");
    expect(calls[3]).toContain("GIN");
    expect(calls[3]).toContain("jsonb_path_ops");
    expect(calls[4]).toContain("hnsw");
    expect(calls[4]).toContain("vector_cosine_ops");
    expect(calls[5]).toContain("CREATE TABLE IF NOT EXISTS embedding_cache");
    expect(calls[5]).toContain("input_hash VARCHAR(64) PRIMARY KEY");
    expect(calls[5]).toContain("vector(768)");
  });

  it("should release the client even if a query fails", async () => {
    mockClientQuery.mockRejectedValueOnce(new Error("SQL error"));

    const { initDatabase } = await import("../src/db.js");
    await expect(initDatabase()).rejects.toThrow("SQL error");
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });
});
