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

const mockClearEmbeddingCache = vi.fn();

vi.mock("../../src/embedding-cache.js", () => ({
  clearEmbeddingCache: mockClearEmbeddingCache,
  generateEmbeddingCached: vi.fn(),
}));

const mockClearResponseCache = vi.fn();
const mockGetResponseCacheStats = vi.fn();

vi.mock("../../src/response-cache.js", () => ({
  clearResponseCache: mockClearResponseCache,
  getResponseCacheStats: mockGetResponseCacheStats,
  responseCacheMiddleware: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock("../../src/db.js", () => ({
  default: { query: vi.fn(), connect: vi.fn() },
}));

const { default: app } = await import("../../src/app.js");

describe("DELETE /cache/embeddings", () => {
  beforeEach(() => {
    mockClearEmbeddingCache.mockReset();
  });

  it("should clear the embedding cache and return deleted count", async () => {
    mockClearEmbeddingCache.mockResolvedValue({ deleted: 17 });

    const res = await request(app)
      .delete("/cache/embeddings")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    expect(res.body).toEqual({ message: "Embedding cache cleared.", deleted: 17 });
    expect(mockClearEmbeddingCache).toHaveBeenCalledOnce();
  });

  it("should return 0 when cache was already empty", async () => {
    mockClearEmbeddingCache.mockResolvedValue({ deleted: 0 });

    const res = await request(app)
      .delete("/cache/embeddings")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    expect(res.body.deleted).toBe(0);
  });

  it("should return 500 on database error", async () => {
    mockClearEmbeddingCache.mockRejectedValue(new Error("DB down"));

    const res = await request(app)
      .delete("/cache/embeddings")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(500);

    expect(res.body.error).toBe("Internal server error.");
  });
});

describe("DELETE /cache/responses", () => {
  beforeEach(() => {
    mockClearResponseCache.mockReset();
  });

  it("should clear the response cache and return deleted count", async () => {
    mockClearResponseCache.mockReturnValue({ deleted: 5 });

    const res = await request(app)
      .delete("/cache/responses")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    expect(res.body).toEqual({ message: "Response cache cleared.", deleted: 5 });
    expect(mockClearResponseCache).toHaveBeenCalledOnce();
  });

  it("should return 0 when response cache was empty", async () => {
    mockClearResponseCache.mockReturnValue({ deleted: 0 });

    const res = await request(app)
      .delete("/cache/responses")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    expect(res.body.deleted).toBe(0);
  });
});

describe("GET /cache/stats", () => {
  beforeEach(() => {
    mockGetResponseCacheStats.mockReset();
  });

  it("should return stats for both caches", async () => {
    mockGetResponseCacheStats.mockReturnValue({ size: 3, ttlHours: 2 });

    const res = await request(app).get("/cache/stats").expect(200);

    expect(res.body).toMatchObject({
      embeddings: { description: expect.any(String) },
      responses: {
        size: 3,
        ttlHours: 2,
        description: expect.any(String),
      },
    });
  });

  it("should include ttlHours in the response description", async () => {
    mockGetResponseCacheStats.mockReturnValue({ size: 0, ttlHours: 4 });

    const res = await request(app).get("/cache/stats").expect(200);

    expect(res.body.responses.description).toContain("4");
  });
});
