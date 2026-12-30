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
const FAKE_UUID_2 = "11111111-2222-3333-4444-555555555555";

const mockPoolQuery = vi.fn().mockResolvedValue({ rows: [] });

vi.mock("../../src/db.js", () => ({
  default: {
    query: mockPoolQuery,
    connect: vi.fn(),
  },
}));

const mockGenerateEmbeddingCached = vi.fn().mockResolvedValue(FAKE_EMBEDDING);

vi.mock("../../src/embedding-cache.js", () => ({
  generateEmbeddingCached: mockGenerateEmbeddingCached,
}));

vi.mock("../../src/response-cache.js", () => ({
  responseCacheMiddleware: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

const { default: app } = await import("../../src/app.js");

describe("POST /search/exact", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
  });

  it("should search by criteria using JSONB @> operator", async () => {
    const entity = { id: FAKE_UUID, payload: { status: "active" } };
    mockPoolQuery.mockResolvedValue({ rows: [entity] });

    const res = await request(app)
      .post("/search/exact")
      .send({ criteria: { status: "active" } })
      .expect(200);

    expect(res.body).toEqual([entity]);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("payload @>");
    expect(sql).toContain("is_deleted = false");
    expect(sql).toContain("LIMIT $2");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[0]).toBe(JSON.stringify({ status: "active" }));
    expect(params[1]).toBe(100);
  });

  it("should search by text using ILIKE operator", async () => {
    const entity = { id: FAKE_UUID, payload: { name: "Foobar" } };
    mockPoolQuery.mockResolvedValue({ rows: [entity] });

    const res = await request(app)
      .post("/search/exact")
      .send({ text: "Foo" })
      .expect(200);

    expect(res.body).toEqual([entity]);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("ILIKE");
    expect(sql).toContain("ESCAPE '\\'");
    expect(sql).toContain("LIMIT $2");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[0]).toBe("%Foo%");
    expect(params[1]).toBe(100);
  });

  it("should escape ILIKE metacharacters and honor bounded limit", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/exact")
      .send({ text: "100%_test\\path", limit: 250 })
      .expect(200);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("ILIKE $1 ESCAPE '\\'");
    expect(sql).toContain("LIMIT $2");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[0]).toBe("%100\\%\\_test\\\\path%");
    expect(params[1]).toBe(100);
  });

  it("should combine criteria and text filters", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/exact")
      .send({ criteria: { type: "task" }, text: "urgent" })
      .expect(200);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("payload @>");
    expect(sql).toContain("ILIKE");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[0]).toBe(JSON.stringify({ type: "task" }));
    expect(params[1]).toBe("%urgent%");
  });

  it("should use correct parameter indices when both criteria and text are provided", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/exact")
      .send({ criteria: { a: 1 }, text: "b" })
      .expect(200);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("$1");
    expect(sql).toContain("$2");
  });

  it("should return 400 when neither criteria nor text is provided", async () => {
    const res = await request(app)
      .post("/search/exact")
      .send({})
      .expect(400);

    expect(res.body.error).toMatch(/criteria/i);
  });

  it("should return empty array when no matches found", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    const res = await request(app)
      .post("/search/exact")
      .send({ criteria: { nothing: "here" } })
      .expect(200);

    expect(res.body).toEqual([]);
  });

  it("should return 500 on database error", async () => {
    mockPoolQuery.mockRejectedValue(new Error("DB error"));

    const res = await request(app)
      .post("/search/exact")
      .send({ criteria: { a: 1 } })
      .expect(500);

    expect(res.body.error).toBe("Internal server error.");
  });
});

describe("POST /search/semantic", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
    mockGenerateEmbeddingCached.mockResolvedValue(FAKE_EMBEDDING);
  });

  it("should generate embedding from query and search by vector distance", async () => {
    const results = [
      { id: FAKE_UUID, payload: { title: "Close match" }, distance: 0.1 },
      { id: FAKE_UUID_2, payload: { title: "Far match" }, distance: 0.9 },
    ];
    mockPoolQuery.mockResolvedValue({ rows: results });

    const res = await request(app)
      .post("/search/semantic")
      .send({ query: "find similar things", limit: 5 })
      .expect(200);

    expect(res.body).toEqual(results);
    expect(mockGenerateEmbeddingCached).toHaveBeenCalledWith("find similar things");

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("<->");
    expect(sql).toContain("is_deleted = false");
    expect(sql).toContain("LIMIT");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[1]).toBe(5);
  });

  it("should default limit to 10 when not provided", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/semantic")
      .send({ query: "test" })
      .expect(200);

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[1]).toBe(10);
  });

  it("should default limit to 10 when negative", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/semantic")
      .send({ query: "test", limit: -1 })
      .expect(200);

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    expect(params[1]).toBe(10);
  });

  it("should pass vector literal with ::vector cast", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/semantic")
      .send({ query: "test", limit: 3 })
      .expect(200);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("::vector");

    const params = mockPoolQuery.mock.calls[0]![1] as unknown[];
    const vectorParam = params[0] as string;
    expect(vectorParam).toMatch(/^\[[\d.,e-]+\]$/);
  });

  it("should filter out deleted and null-embedding entities", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await request(app)
      .post("/search/semantic")
      .send({ query: "test" })
      .expect(200);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("is_deleted = false");
    expect(sql).toContain("embedding IS NOT NULL");
  });

  it("should return 400 when query is missing", async () => {
    const res = await request(app)
      .post("/search/semantic")
      .send({ limit: 5 })
      .expect(400);

    expect(res.body.error).toMatch(/query/i);
  });

  it("should return 400 when query is not a string", async () => {
    await request(app)
      .post("/search/semantic")
      .send({ query: 123, limit: 5 })
      .expect(400);
  });

  it("should return 500 on database error", async () => {
    mockPoolQuery.mockRejectedValue(new Error("timeout"));

    const res = await request(app)
      .post("/search/semantic")
      .send({ query: "test" })
      .expect(500);

    expect(res.body.error).toBe("Internal server error.");
  });

  it("should return 500 when embedding generation fails", async () => {
    mockGenerateEmbeddingCached.mockRejectedValue(new Error("model error"));

    const res = await request(app)
      .post("/search/semantic")
      .send({ query: "test" })
      .expect(500);

    expect(res.body.error).toBe("Internal server error.");
  });
});
