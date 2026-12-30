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

vi.mock("../../src/response-cache.js", () => ({
  responseCacheMiddleware: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  clearResponseCache: vi.fn(() => ({ deleted: 0 })),
}));

const { default: app } = await import("../../src/app.js");

describe("POST /entities", () => {
  beforeEach(() => {
    mockGenerateEmbeddingCached.mockResolvedValue(FAKE_EMBEDDING);
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  it("should create an entity and return 201 with id + payload", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] }) // INSERT entities
      .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger
      .mockResolvedValueOnce({ rows: [] }); // COMMIT

    const payload = { title: "Test Task", priority: "high" };
    const res = await request(app)
      .post("/entities")
      .send({ payload })
      .expect(201);

    expect(res.body).toEqual({ id: FAKE_UUID, payload });
    expect(mockGenerateEmbeddingCached).toHaveBeenCalledWith(payload);
  });

  it("should use BEGIN and COMMIT in the transaction", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await request(app)
      .post("/entities")
      .send({ payload: { x: 1 } })
      .expect(201);

    const calls = mockClientQuery.mock.calls;
    expect(calls[0]![0]).toBe("BEGIN");
    expect(calls[calls.length - 1]![0]).toBe("COMMIT");
  });

  it("should write a CREATE entry to the event_ledger", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await request(app)
      .post("/entities")
      .send({ payload: { a: 1 } })
      .expect(201);

    const ledgerCall = mockClientQuery.mock.calls[2];
    expect(ledgerCall![0]).toContain("INSERT INTO event_ledger");
    expect(ledgerCall![0]).toContain("'CREATE'");
    expect(ledgerCall![1]).toEqual([FAKE_UUID]);
  });

  it("should store the embedding as a vector literal", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: FAKE_UUID }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await request(app)
      .post("/entities")
      .send({ payload: { a: 1 } })
      .expect(201);

    const insertCall = mockClientQuery.mock.calls[1];
    expect(insertCall![0]).toContain("::vector");
    const vectorArg = insertCall![1]![1] as string;
    expect(vectorArg).toMatch(/^\[[\d.,e-]+\]$/);
  });

  it("should return 400 when payload is missing", async () => {
    const res = await request(app).post("/entities").send({}).expect(400);
    expect(res.body.error).toMatch(/payload/i);
  });

  it("should return 400 when payload is not an object", async () => {
    await request(app)
      .post("/entities")
      .send({ payload: "string" })
      .expect(400);
  });

  it("should ROLLBACK and return 500 on database error", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockRejectedValueOnce(new Error("DB down")); // INSERT fails

    const res = await request(app)
      .post("/entities")
      .send({ payload: { a: 1 } })
      .expect(500);

    expect(res.body.error).toBe("Internal server error.");
    const rollbackCall = mockClientQuery.mock.calls.find(
      (c: unknown[]) => c[0] === "ROLLBACK"
    );
    expect(rollbackCall).toBeDefined();
  });

  it("should release the client even after an error", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("DB down"));

    await request(app).post("/entities").send({ payload: { a: 1 } });
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });
});

describe("GET /entities/:id", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
  });

  it("should return the entity when found", async () => {
    const entity = { id: FAKE_UUID, payload: { name: "Test" } };
    mockPoolQuery.mockResolvedValue({ rows: [entity] });

    const res = await request(app).get(`/entities/${FAKE_UUID}`).expect(200);
    expect(res.body).toEqual(entity);
  });

  it("should filter by is_deleted = false", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app).get(`/entities/${FAKE_UUID}`).expect(404);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("is_deleted = false");
  });

  it("should return 404 when entity is not found", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    const res = await request(app).get(`/entities/${FAKE_UUID}`).expect(404);
    expect(res.body.error).toBe("Entity not found.");
  });

  it("should return 400 when PostgreSQL reports invalid UUID (22P02)", async () => {
    mockPoolQuery.mockRejectedValue(Object.assign(new Error("invalid input syntax for type uuid"), { code: "22P02" }));

    const res = await request(app).get("/entities/not-a-uuid").expect(400);
    expect(res.body).toEqual({ error: "Invalid entity ID." });
  });

  it("should return 500 on database error", async () => {
    mockPoolQuery.mockRejectedValue(new Error("Connection lost"));

    const res = await request(app).get(`/entities/${FAKE_UUID}`).expect(500);
    expect(res.body.error).toBe("Internal server error.");
  });
});

describe("PUT /entities/:id", () => {
  beforeEach(() => {
    mockGenerateEmbeddingCached.mockResolvedValue(FAKE_EMBEDDING);
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  it("should update entity, save previous payload to ledger, and recalculate embedding", async () => {
    const oldPayload = { title: "Old", status: "pending" };
    const newPayload = { title: "New", status: "done" };

    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ payload: oldPayload }] }) // SELECT current
      .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger
      .mockResolvedValueOnce({ rows: [] }) // UPDATE entities
      .mockResolvedValueOnce({ rows: [] }); // COMMIT

    const res = await request(app)
      .put(`/entities/${FAKE_UUID}`)
      .send({ payload: newPayload })
      .expect(200);

    expect(res.body).toEqual({ id: FAKE_UUID, payload: newPayload });
    expect(mockGenerateEmbeddingCached).toHaveBeenCalledWith(newPayload);

    const selectCall = mockClientQuery.mock.calls[1];
    expect(selectCall![0]).toContain("FOR UPDATE");

    const ledgerCall = mockClientQuery.mock.calls[2];
    expect(ledgerCall![0]).toContain("INSERT INTO event_ledger");
    expect(ledgerCall![0]).toContain("'UPDATE'");
    expect(ledgerCall![1]).toEqual([FAKE_UUID, JSON.stringify(oldPayload)]);
  });

  it("should use a transaction with BEGIN and COMMIT", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ payload: {} }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await request(app)
      .put(`/entities/${FAKE_UUID}`)
      .send({ payload: { x: 1 } })
      .expect(200);

    const calls = mockClientQuery.mock.calls;
    expect(calls[0]![0]).toBe("BEGIN");
    expect(calls[calls.length - 1]![0]).toBe("COMMIT");
  });

  it("should return 404 and ROLLBACK if entity does not exist", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [] }); // SELECT — not found

    const res = await request(app)
      .put(`/entities/${FAKE_UUID}`)
      .send({ payload: { x: 1 } })
      .expect(404);

    expect(res.body.error).toBe("Entity not found.");
    const rollbackCall = mockClientQuery.mock.calls.find(
      (c: unknown[]) => c[0] === "ROLLBACK"
    );
    expect(rollbackCall).toBeDefined();
  });

  it("should return 400 when payload is missing", async () => {
    const res = await request(app).put(`/entities/${FAKE_UUID}`).send({}).expect(400);
    expect(res.body.error).toMatch(/payload/i);
  });

  it("should return 400 and ROLLBACK when PostgreSQL reports invalid UUID (22P02)", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(Object.assign(new Error("invalid input syntax for type uuid"), { code: "22P02" }));

    const res = await request(app)
      .put("/entities/not-a-uuid")
      .send({ payload: { x: 1 } })
      .expect(400);

    expect(res.body).toEqual({ error: "Invalid entity ID." });
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });

  it("should ROLLBACK and release client on error", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ payload: {} }] })
      .mockRejectedValueOnce(new Error("Ledger insert failed"));

    await request(app)
      .put(`/entities/${FAKE_UUID}`)
      .send({ payload: { x: 1 } })
      .expect(500);

    const rollbackCall = mockClientQuery.mock.calls.find(
      (c: unknown[]) => c[0] === "ROLLBACK"
    );
    expect(rollbackCall).toBeDefined();
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });
});

describe("DELETE /entities/:id", () => {
  beforeEach(() => {
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  it("should soft-delete entity and record DELETE in ledger", async () => {
    const existingPayload = { title: "To Delete" };

    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ payload: existingPayload }] }) // SELECT
      .mockResolvedValueOnce({ rows: [] }) // INSERT event_ledger
      .mockResolvedValueOnce({ rows: [] }) // UPDATE is_deleted = true
      .mockResolvedValueOnce({ rows: [] }); // COMMIT

    const res = await request(app)
      .delete(`/entities/${FAKE_UUID}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    expect(res.body).toEqual({ message: "Entity deleted.", id: FAKE_UUID });

    const selectCall = mockClientQuery.mock.calls[1];
    expect(selectCall![0]).toContain("FOR UPDATE");

    const ledgerCall = mockClientQuery.mock.calls[2];
    expect(ledgerCall![0]).toContain("'DELETE'");
    expect(ledgerCall![1]).toEqual([FAKE_UUID, JSON.stringify(existingPayload)]);

    const updateCall = mockClientQuery.mock.calls[3];
    expect(updateCall![0]).toContain("is_deleted = true");
  });

  it("should use a transaction with BEGIN and COMMIT", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ payload: {} }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await request(app)
      .delete(`/entities/${FAKE_UUID}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    const calls = mockClientQuery.mock.calls;
    expect(calls[0]![0]).toBe("BEGIN");
    expect(calls[calls.length - 1]![0]).toBe("COMMIT");
  });

  it("should return 404 if entity is not found or already deleted", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [] }); // SELECT — empty

    const res = await request(app)
      .delete(`/entities/${FAKE_UUID}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(404);

    expect(res.body.error).toBe("Entity not found.");
  });

  it("should return 400 and ROLLBACK when PostgreSQL reports invalid UUID (22P02)", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(Object.assign(new Error("invalid input syntax for type uuid"), { code: "22P02" }));

    const res = await request(app)
      .delete("/entities/not-a-uuid")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(400);

    expect(res.body).toEqual({ error: "Invalid entity ID." });
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });

  it("should ROLLBACK and release client on error", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ payload: {} }] })
      .mockRejectedValueOnce(new Error("Crash"));

    await request(app)
      .delete(`/entities/${FAKE_UUID}`)
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(500);

    const rollbackCall = mockClientQuery.mock.calls.find(
      (c: unknown[]) => c[0] === "ROLLBACK"
    );
    expect(rollbackCall).toBeDefined();
    expect(mockClientRelease).toHaveBeenCalledOnce();
  });
});
