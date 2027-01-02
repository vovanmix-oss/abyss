import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPoolQuery = vi.fn();

vi.mock("../src/db.js", () => ({
  default: { query: mockPoolQuery },
}));

const mockGenerateEmbedding = vi.fn();

vi.mock("../src/embeddings.js", () => ({
  generateEmbedding: mockGenerateEmbedding,
}));

const FAKE_EMBEDDING = Array.from({ length: 768 }, (_, i) => i * 0.001);

const {
  getCachedEmbedding,
  setCachedEmbedding,
  clearEmbeddingCache,
  generateEmbeddingCached,
} = await import("../src/embedding-cache.js");

describe("getCachedEmbedding", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset();
  });

  it("should return null when no cached entry exists", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    const result = await getCachedEmbedding("hello world");

    expect(result).toBeNull();
    expect(mockPoolQuery).toHaveBeenCalledWith(
      expect.stringContaining("SELECT embedding::text FROM embedding_cache"),
      [expect.any(String)]
    );
  });

  it("should return parsed embedding when cache hit", async () => {
    const vectorStr = `[${FAKE_EMBEDDING.join(",")}]`;
    mockPoolQuery.mockResolvedValue({ rows: [{ embedding: vectorStr }] });

    const result = await getCachedEmbedding("hello world");

    expect(result).toHaveLength(768);
    expect(result![0]).toBeCloseTo(FAKE_EMBEDDING[0]!);
  });

  it("should use SHA-256 hash of the input text as key", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await getCachedEmbedding("test input");

    const hashArg = mockPoolQuery.mock.calls[0]![1]![0] as string;
    expect(hashArg).toMatch(/^[0-9a-f]{64}$/);
  });

  it("should produce different hashes for different inputs", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await getCachedEmbedding("input A");
    await getCachedEmbedding("input B");

    const hashA = mockPoolQuery.mock.calls[0]![1]![0] as string;
    const hashB = mockPoolQuery.mock.calls[1]![1]![0] as string;
    expect(hashA).not.toBe(hashB);
  });

  it("should produce the same hash for the same input", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [] });

    await getCachedEmbedding("same input");
    await getCachedEmbedding("same input");

    const hashA = mockPoolQuery.mock.calls[0]![1]![0] as string;
    const hashB = mockPoolQuery.mock.calls[1]![1]![0] as string;
    expect(hashA).toBe(hashB);
  });
});

describe("setCachedEmbedding", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 1 });
  });

  it("should insert the embedding with a vector literal", async () => {
    await setCachedEmbedding("my text", FAKE_EMBEDDING);

    expect(mockPoolQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO embedding_cache"),
      [expect.any(String), expect.stringMatching(/^\[[\d.,e-]+\]$/)]
    );
  });

  it("should use ON CONFLICT DO NOTHING to avoid duplicate errors", async () => {
    await setCachedEmbedding("duplicate text", FAKE_EMBEDDING);

    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("ON CONFLICT");
    expect(sql).toContain("DO NOTHING");
  });

  it("should use a 64-char hex hash as the key", async () => {
    await setCachedEmbedding("some text", FAKE_EMBEDDING);

    const hashArg = mockPoolQuery.mock.calls[0]![1]![0] as string;
    expect(hashArg).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("clearEmbeddingCache", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset();
  });

  it("should delete all rows from embedding_cache and return count", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [], rowCount: 42 });

    const result = await clearEmbeddingCache();

    expect(result).toEqual({ deleted: 42 });
    const sql = mockPoolQuery.mock.calls[0]![0] as string;
    expect(sql).toContain("DELETE FROM embedding_cache");
  });

  it("should return 0 when table was already empty", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    const result = await clearEmbeddingCache();

    expect(result.deleted).toBe(0);
  });

  it("should handle null rowCount gracefully", async () => {
    mockPoolQuery.mockResolvedValue({ rows: [], rowCount: null });

    const result = await clearEmbeddingCache();

    expect(result.deleted).toBe(0);
  });
});

describe("generateEmbeddingCached", () => {
  beforeEach(() => {
    mockPoolQuery.mockReset();
    mockGenerateEmbedding.mockReset().mockResolvedValue(FAKE_EMBEDDING);
  });

  it("should return cached embedding without calling generateEmbedding", async () => {
    const vectorStr = `[${FAKE_EMBEDDING.join(",")}]`;
    mockPoolQuery.mockResolvedValue({ rows: [{ embedding: vectorStr }] });

    const result = await generateEmbeddingCached("cached text");

    expect(result).toHaveLength(768);
    expect(mockGenerateEmbedding).not.toHaveBeenCalled();
  });

  it("should call generateEmbedding and store result on cache miss", async () => {
    // First query: cache miss; second query: insert
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const result = await generateEmbeddingCached("new text");

    expect(mockGenerateEmbedding).toHaveBeenCalledWith("new text");
    expect(result).toEqual(FAKE_EMBEDDING);
    expect(mockPoolQuery).toHaveBeenCalledTimes(2);
  });

  it("should stringify object payloads before hashing", async () => {
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await generateEmbeddingCached({ key: "value" });

    expect(mockGenerateEmbedding).toHaveBeenCalledWith({ key: "value" });
  });

  it("should pass string payload directly to generateEmbedding", async () => {
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await generateEmbeddingCached("plain string");

    expect(mockGenerateEmbedding).toHaveBeenCalledWith("plain string");
  });

  it("should store the freshly computed embedding in the cache", async () => {
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await generateEmbeddingCached("store me");

    const insertCall = mockPoolQuery.mock.calls[1];
    expect(insertCall![0]).toContain("INSERT INTO embedding_cache");
  });

  it("should reject empty or non-finite embedding vectors", async () => {
    await expect(setCachedEmbedding("bad-empty", [])).rejects.toThrow(/non-empty array of finite numbers/);
    await expect(setCachedEmbedding("bad-nan", [0.1, Number.NaN])).rejects.toThrow(/non-empty array of finite numbers/);
    await expect(setCachedEmbedding("bad-inf", [0.1, Number.POSITIVE_INFINITY])).rejects.toThrow(/non-empty array of finite numbers/);
  });
});
