import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";

const savedApiKey = process.env.ABYSS_API_KEY;
beforeEach(() => {
  delete process.env.ABYSS_API_KEY;
});
afterEach(() => {
  if (savedApiKey === undefined) {
    delete process.env.ABYSS_API_KEY;
  } else {
    process.env.ABYSS_API_KEY = savedApiKey;
  }
});

const FAKE_EMBEDDING = Array.from({ length: 768 }, (_, i) => i * 0.001);
const FAKE_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const mockClientQuery = vi.fn().mockResolvedValue({ rows: [] });
const mockClientRelease = vi.fn();
const mockPoolQuery = vi.fn().mockResolvedValue({ rows: [] });
const mockPoolConnect = vi.fn().mockResolvedValue({
  query: mockClientQuery,
  release: mockClientRelease,
});

vi.mock("../../src/db.js", () => ({
  default: {
    query: mockPoolQuery,
    connect: mockPoolConnect,
  },
}));

const mockGenerateEmbeddingCached = vi.fn().mockResolvedValue(FAKE_EMBEDDING);

vi.mock("../../src/embedding-cache.js", () => ({
  generateEmbeddingCached: mockGenerateEmbeddingCached,
}));

const { default: app } = await import("../../src/app.js");

describe("GET /ledger", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
  });

  it("should return all ledger entries in chronological order", async () => {
    const entries = [
      { id: 1, entity_id: FAKE_UUID, action: "CREATE", previous_payload: null, timestamp: "2026-01-01T00:00:00Z" },
      { id: 2, entity_id: FAKE_UUID, action: "UPDATE", previous_payload: { a: 1 }, timestamp: "2026-01-01T01:00:00Z" },
    ];
    mockPoolQuery.mockResolvedValue({ rows: entries });

    const res = await request(app).get("/ledger").expect(200);

    expect(res.body).toEqual(entries);
    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("ORDER BY timestamp ASC");
    expect(sql).toContain("LIMIT $1");
    expect(mockPoolQuery.mock.calls[0]![1]).toEqual([200]);
  });

  it("should respect bounded limit query parameter on GET /ledger", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app).get("/ledger?limit=50").expect(200);
    expect(mockPoolQuery.mock.calls[0]![1]).toEqual([50]);

    await request(app).get("/ledger?limit=5000").expect(200);
    expect(mockPoolQuery.mock.calls[1]![1]).toEqual([1000]);

    await request(app).get("/ledger?limit=-5").expect(200);
    expect(mockPoolQuery.mock.calls[2]![1]).toEqual([200]);
  });

  it("should return empty array when no events exist", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    const res = await request(app).get("/ledger").expect(200);
    expect(res.body).toEqual([]);
  });

  it("should return 500 on database error", async () => {
    mockPoolQuery.mockRejectedValue(new Error("DB error"));

    const res = await request(app).get("/ledger").expect(500);
    expect(res.body.error).toBe("Internal server error.");
  });
});

describe("POST /revert/:ledger_id", () => {
  beforeEach(() => {
    mockGenerateEmbeddingCached.mockResolvedValue(FAKE_EMBEDDING);
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  it("should return 400 for non-numeric ledger_id", async () => {
    const res = await request(app).post("/revert/abc").set("X-Requested-With", "XMLHttpRequest").expect(400);
    expect(res.body.error).toBe("Invalid ledger ID.");
  });

  it("should return 404 when ledger entry does not exist", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [] }); // SELECT from event_ledger — not found

    const res = await request(app).post("/revert/999").set("X-Requested-With", "XMLHttpRequest").expect(404);
    expect(res.body.error).toBe("Ledger entry not found.");

    const rollbackCall = mockClientQuery.mock.calls.find(
      (c: unknown[]) => c[0] === "ROLLBACK"
    );
    expect(rollbackCall).toBeDefined();
  });

  describe("Revert UPDATE", () => {
    const previousPayload = { title: "Before", status: "old" };
    const currentPayload = { title: "After", status: "new" };

    it("should restore previous_payload, recalculate embedding, and log reverse UPDATE", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ // SELECT from event_ledger
          rows: [{
            id: 5, entity_id: FAKE_UUID, action: "UPDATE",
            previous_payload: previousPayload,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: currentPayload }] }) // SELECT current entity
        .mockResolvedValueOnce({ rows: [] }) // UPDATE entities (restore)
        .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger (reverse entry)
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const res = await request(app).post("/revert/5").set("X-Requested-With", "XMLHttpRequest").expect(200);

      expect(res.body).toEqual({
        message: `Reverted UPDATE action on entity ${FAKE_UUID}.`,
        entity_id: FAKE_UUID,
      });

      expect(mockGenerateEmbeddingCached).toHaveBeenCalledWith(previousPayload);

      // Entity UPDATE restores previous payload
      const updateCall = mockClientQuery.mock.calls[3];
      expect(updateCall![0]).toContain("UPDATE entities SET payload");
      expect(updateCall![1]![0]).toBe(JSON.stringify(previousPayload));

      // Reverse ledger entry saves current payload
      const reverseCall = mockClientQuery.mock.calls[4];
      expect(reverseCall![0]).toContain("INSERT INTO event_ledger");
      expect(reverseCall![0]).toContain("'UPDATE'");
      expect(reverseCall![1]![1]).toBe(JSON.stringify(currentPayload));
    });

    it("should pass the recalculated embedding vector to the UPDATE query", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 5, entity_id: FAKE_UUID, action: "UPDATE",
            previous_payload: previousPayload,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: currentPayload }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await request(app).post("/revert/5").set("X-Requested-With", "XMLHttpRequest").expect(200);

      const updateCall = mockClientQuery.mock.calls[3];
      expect(updateCall![0]).toContain("::vector");
      const vectorArg = updateCall![1]![1] as string;
      expect(vectorArg).toMatch(/^\[[\d.,e-]+\]$/);
    });

    it("should return 400 when UPDATE ledger entry has no previous_payload", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 5, entity_id: FAKE_UUID, action: "UPDATE",
            previous_payload: null,
          }],
        });

      const res = await request(app).post("/revert/5").set("X-Requested-With", "XMLHttpRequest").expect(400);
      expect(res.body.error).toBe("No previous payload to restore.");
    });

    it("should handle null current payload gracefully", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 5, entity_id: FAKE_UUID, action: "UPDATE",
            previous_payload: previousPayload,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: null }] }) // SELECT current — null payload
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const res = await request(app).post("/revert/5").set("X-Requested-With", "XMLHttpRequest").expect(200);
      expect(res.body.entity_id).toBe(FAKE_UUID);

      const reverseCall = mockClientQuery.mock.calls[4];
      expect(reverseCall![1]![1]).toBeNull();
    });
  });

  describe("Revert DELETE", () => {
    it("should set is_deleted = false and log a CREATE entry", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ // SELECT from event_ledger
          rows: [{
            id: 10, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { title: "Deleted item" },
          }],
        })
        .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] }) // SELECT ... FOR UPDATE
        .mockResolvedValueOnce({ rows: [] }) // UPDATE is_deleted = false
        .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger (CREATE)
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const res = await request(app).post("/revert/10").set("X-Requested-With", "XMLHttpRequest").expect(200);

      expect(res.body).toEqual({
        message: `Reverted DELETE action on entity ${FAKE_UUID}.`,
        entity_id: FAKE_UUID,
      });

      const restoreCall = mockClientQuery.mock.calls[3];
      expect(restoreCall![0]).toContain("is_deleted = false");
      expect(restoreCall![1]).toEqual([FAKE_UUID]);

      const ledgerCall = mockClientQuery.mock.calls[4];
      expect(ledgerCall![0]).toContain("'CREATE'");
      expect(ledgerCall![0]).toContain("INSERT INTO event_ledger");
    });

    it("should not call generateEmbedding (no payload rewrite needed)", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 10, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { x: 1 },
          }],
        })
        .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      mockGenerateEmbeddingCached.mockClear();
      await request(app).post("/revert/10").set("X-Requested-With", "XMLHttpRequest").expect(200);
      expect(mockGenerateEmbeddingCached).not.toHaveBeenCalled();
    });
  });

  describe("Revert CREATE", () => {
    it("should set is_deleted = true and log a DELETE entry with current payload", async () => {
      const currentPayload = { title: "Created item" };

      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ // SELECT from event_ledger
          rows: [{
            id: 1, entity_id: FAKE_UUID, action: "CREATE",
            previous_payload: null,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: currentPayload }] }) // SELECT current
        .mockResolvedValueOnce({ rows: [] }) // UPDATE is_deleted = true
        .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger (DELETE)
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const res = await request(app).post("/revert/1").set("X-Requested-With", "XMLHttpRequest").expect(200);

      expect(res.body).toEqual({
        message: `Reverted CREATE action on entity ${FAKE_UUID}.`,
        entity_id: FAKE_UUID,
      });

      const deleteCall = mockClientQuery.mock.calls[3];
      expect(deleteCall![0]).toContain("is_deleted = true");

      const ledgerCall = mockClientQuery.mock.calls[4];
      expect(ledgerCall![0]).toContain("'DELETE'");
      expect(ledgerCall![1]![1]).toBe(JSON.stringify(currentPayload));
    });

    it("should handle entity with null payload when reverting CREATE", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 1, entity_id: FAKE_UUID, action: "CREATE",
            previous_payload: null,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: null }] }) // SELECT current — null payload
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const res = await request(app).post("/revert/1").set("X-Requested-With", "XMLHttpRequest").expect(200);
      expect(res.body.entity_id).toBe(FAKE_UUID);

      const ledgerCall = mockClientQuery.mock.calls[4];
      expect(ledgerCall![1]![1]).toBeNull();
    });

    it("should not call generateEmbedding (soft delete only)", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 1, entity_id: FAKE_UUID, action: "CREATE",
            previous_payload: null,
          }],
        })
        .mockResolvedValueOnce({ rows: [{ payload: { x: 1 } }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      mockGenerateEmbeddingCached.mockClear();
      await request(app).post("/revert/1").set("X-Requested-With", "XMLHttpRequest").expect(200);
      expect(mockGenerateEmbeddingCached).not.toHaveBeenCalled();
    });
  });

  describe("Transaction safety", () => {
    it("should always use BEGIN and COMMIT on success", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({
          rows: [{
            id: 10, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { x: 1 },
          }],
        })
        .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      await request(app).post("/revert/10").set("X-Requested-With", "XMLHttpRequest").expect(200);

      const calls = mockClientQuery.mock.calls;
      expect(calls[0]![0]).toBe("BEGIN");
      expect(calls[calls.length - 1]![0]).toBe("COMMIT");
    });

    it("should ROLLBACK on error and release client", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({
          rows: [{
            id: 5, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { x: 1 },
          }],
        })
        .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
        .mockRejectedValueOnce(new Error("Crash")); // UPDATE fails

      await request(app).post("/revert/5").set("X-Requested-With", "XMLHttpRequest").expect(500);

      const rollbackCall = mockClientQuery.mock.calls.find(
        (c: unknown[]) => c[0] === "ROLLBACK"
      );
      expect(rollbackCall).toBeDefined();
      expect(mockClientRelease).toHaveBeenCalledOnce();
    });

    it("should release client even on success", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{
            id: 10, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { x: 1 },
          }],
        })
        .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await request(app).post("/revert/10").set("X-Requested-With", "XMLHttpRequest").expect(200);
      expect(mockClientRelease).toHaveBeenCalledOnce();
    });

    it("should reject ledger_id 0 and values exceeding INT4 max with 400", async () => {
      await request(app).post("/revert/0").set("X-Requested-With", "XMLHttpRequest").expect(400);
      await request(app).post("/revert/2147483648").set("X-Requested-With", "XMLHttpRequest").expect(400);
    });

    it("should return 404 when reverting DELETE for a missing entity", async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({
          rows: [{
            id: 11, entity_id: FAKE_UUID, action: "DELETE",
            previous_payload: { x: 1 },
          }],
        })
        .mockResolvedValueOnce({ rows: [] }) // SELECT ... FOR UPDATE empty
        .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

      await request(app).post("/revert/11").set("X-Requested-With", "XMLHttpRequest").expect(404);
      const lockCall = mockClientQuery.mock.calls.find(
        (c: unknown[]) => typeof c[0] === "string" && c[0].includes("FOR UPDATE")
      );
      expect(lockCall).toBeDefined();
    });
  });
});
