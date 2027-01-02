import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Request, Response } from "express";

// Import fresh module state for each test group
const {
  getCachedResponse,
  setCachedResponse,
  clearResponseCache,
  getResponseCacheStats,
  getResponseCacheTTLMs,
  buildCacheKey,
  responseCacheMiddleware,
  MAX_RESPONSE_CACHE_ENTRY_BYTES,
  MAX_RESPONSE_CACHE_TOTAL_BYTES,
} = await import("../src/response-cache.js");

beforeEach(() => {
  clearResponseCache();
});

describe("getResponseCacheTTLMs", () => {
  afterEach(() => {
    delete process.env.RESPONSE_CACHE_TTL_HOURS;
  });

  it("should default to 1 hour when env var is not set", () => {
    delete process.env.RESPONSE_CACHE_TTL_HOURS;
    expect(getResponseCacheTTLMs()).toBe(60 * 60 * 1000);
  });

  it("should use the configured number of hours", () => {
    process.env.RESPONSE_CACHE_TTL_HOURS = "2";
    expect(getResponseCacheTTLMs()).toBe(2 * 60 * 60 * 1000);
  });

  it("should fall back to 1 hour for invalid value", () => {
    process.env.RESPONSE_CACHE_TTL_HOURS = "invalid";
    expect(getResponseCacheTTLMs()).toBe(60 * 60 * 1000);
  });

  it("should fall back to 1 hour for zero", () => {
    process.env.RESPONSE_CACHE_TTL_HOURS = "0";
    expect(getResponseCacheTTLMs()).toBe(60 * 60 * 1000);
  });

  it("should fall back to 1 hour for negative value", () => {
    process.env.RESPONSE_CACHE_TTL_HOURS = "-1";
    expect(getResponseCacheTTLMs()).toBe(60 * 60 * 1000);
  });
});

describe("getCachedResponse / setCachedResponse", () => {
  it("should return null for unknown key", () => {
    expect(getCachedResponse("nonexistent")).toBeNull();
  });

  it("should return the stored value on cache hit", () => {
    setCachedResponse("key1", { data: "hello" });
    expect(getCachedResponse("key1")).toEqual({ data: "hello" });
  });

  it("should return null and evict entry after TTL has elapsed", () => {
    const now = Date.now();
    const ttl = getResponseCacheTTLMs();
    setCachedResponse("expired-key", { stale: true });

    // Advance clock past expiry
    vi.spyOn(Date, "now").mockReturnValue(now + ttl + 1000);
    expect(getCachedResponse("expired-key")).toBeNull();
    vi.restoreAllMocks();
  });

  it("should store arrays correctly", () => {
    setCachedResponse("array-key", [1, 2, 3]);
    expect(getCachedResponse("array-key")).toEqual([1, 2, 3]);
  });

  it("should skip caching entries larger than MAX_RESPONSE_CACHE_ENTRY_BYTES (256 KB)", () => {
    const oversized = "a".repeat(MAX_RESPONSE_CACHE_ENTRY_BYTES + 1);
    setCachedResponse("too-big", oversized);

    expect(getCachedResponse("too-big")).toBeNull();
    expect(getResponseCacheStats().size).toBe(0);
    expect(getResponseCacheStats().bytes).toBe(0);
  });

  it("should evict oldest entries when total cache size exceeds MAX_RESPONSE_CACHE_TOTAL_BYTES (32 MB)", () => {
    const chunkPayload = "x".repeat(MAX_RESPONSE_CACHE_ENTRY_BYTES - 2); // JSON quotes add 2 bytes => exactly 256 KB
    const entriesPerLimit = MAX_RESPONSE_CACHE_TOTAL_BYTES / MAX_RESPONSE_CACHE_ENTRY_BYTES;
    const totalToInsert = entriesPerLimit + 3;

    for (let i = 0; i < totalToInsert; i++) {
      setCachedResponse(`big-${i}`, chunkPayload);
    }

    const stats = getResponseCacheStats();
    expect(stats.bytes).toBeLessThanOrEqual(MAX_RESPONSE_CACHE_TOTAL_BYTES);
    expect(stats.size).toBe(entriesPerLimit);
    expect(getCachedResponse("big-0")).toBeNull();
    expect(getCachedResponse("big-1")).toBeNull();
    expect(getCachedResponse("big-2")).toBeNull();
    expect(getCachedResponse("big-3")).toBe(chunkPayload);
    expect(getCachedResponse(`big-${totalToInsert - 1}`)).toBe(chunkPayload);
  });

  it("should subtract bytes accurately on overwrite, expiry, and clear", () => {
    const now = Date.now();
    const ttl = getResponseCacheTTLMs();

    setCachedResponse("k", "a".repeat(100));
    expect(getResponseCacheStats().bytes).toBe(102);

    setCachedResponse("k", "b".repeat(10));
    expect(getResponseCacheStats().size).toBe(1);
    expect(getResponseCacheStats().bytes).toBe(12);

    vi.spyOn(Date, "now").mockReturnValue(now + ttl + 1000);
    expect(getCachedResponse("k")).toBeNull();
    expect(getResponseCacheStats().bytes).toBe(0);
    vi.restoreAllMocks();

    setCachedResponse("k2", "hello");
    expect(getResponseCacheStats().bytes).toBe(7);
    clearResponseCache();
    expect(getResponseCacheStats().bytes).toBe(0);
  });
});

describe("clearResponseCache", () => {
  it("should remove all entries and return deleted count", () => {
    setCachedResponse("k1", "v1");
    setCachedResponse("k2", "v2");
    setCachedResponse("k3", "v3");

    const result = clearResponseCache();

    expect(result.deleted).toBe(3);
    expect(getCachedResponse("k1")).toBeNull();
    expect(getCachedResponse("k2")).toBeNull();
  });

  it("should return 0 when cache is empty", () => {
    const result = clearResponseCache();
    expect(result.deleted).toBe(0);
  });
});

describe("getResponseCacheStats", () => {
  it("should return current cache size", () => {
    setCachedResponse("a", 1);
    setCachedResponse("b", 2);

    const stats = getResponseCacheStats();

    expect(stats.size).toBe(2);
  });

  it("should return ttlHours matching the env configuration", () => {
    const stats = getResponseCacheStats();
    expect(stats.ttlHours).toBe(getResponseCacheTTLMs() / (60 * 60 * 1000));
  });
});

describe("buildCacheKey", () => {
  function makeReq(method: string, path: string, body: unknown): Request {
    return { method, path, body } as unknown as Request;
  }

  it("should produce a 64-char hex string", () => {
    const key = buildCacheKey(makeReq("GET", "/entities/123", {}));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("should produce different keys for different paths", () => {
    const k1 = buildCacheKey(makeReq("GET", "/entities/1", {}));
    const k2 = buildCacheKey(makeReq("GET", "/entities/2", {}));
    expect(k1).not.toBe(k2);
  });

  it("should produce different keys for different methods", () => {
    const k1 = buildCacheKey(makeReq("GET", "/search/exact", {}));
    const k2 = buildCacheKey(makeReq("POST", "/search/exact", {}));
    expect(k1).not.toBe(k2);
  });

  it("should produce different keys for different bodies", () => {
    const k1 = buildCacheKey(makeReq("POST", "/search/exact", { criteria: { a: 1 } }));
    const k2 = buildCacheKey(makeReq("POST", "/search/exact", { criteria: { a: 2 } }));
    expect(k1).not.toBe(k2);
  });

  it("should produce the same key for identical requests", () => {
    const k1 = buildCacheKey(makeReq("POST", "/search/semantic", { query: "hello" }));
    const k2 = buildCacheKey(makeReq("POST", "/search/semantic", { query: "hello" }));
    expect(k1).toBe(k2);
  });

  it("should isolate keys across different sub-router baseUrl values", () => {
    const req1 = { method: "GET", baseUrl: "/entities", path: "/123", body: undefined } as unknown as Request;
    const req2 = { method: "GET", baseUrl: "/archive", path: "/123", body: undefined } as unknown as Request;
    expect(buildCacheKey(req1)).not.toBe(buildCacheKey(req2));
  });
});

describe("responseCacheMiddleware", () => {
  function makeReq(method: string, path: string, body: unknown): Request {
    return { method, path, body } as unknown as Request;
  }

  function makeRes(): { res: Response; jsonSpy: ReturnType<typeof vi.fn> } {
    const jsonSpy = vi.fn().mockReturnThis();
    const res = {
      statusCode: 200,
      json: jsonSpy,
    } as unknown as Response;
    return { res, jsonSpy };
  }

  beforeEach(() => {
    clearResponseCache();
  });

  it("should call next() on cache miss", () => {
    const req = makeReq("GET", "/entities/1", {});
    const { res, jsonSpy } = makeRes();
    const next = vi.fn();

    responseCacheMiddleware(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(jsonSpy).not.toHaveBeenCalled();
  });

  it("should return cached response immediately without calling next()", () => {
    const req = makeReq("GET", "/entities/1", {});
    const { res } = makeRes();
    const key = buildCacheKey(req);
    setCachedResponse(key, { id: "1", payload: { cached: true } });

    const next = vi.fn();
    responseCacheMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ id: "1", payload: { cached: true } });
  });

  it("should store successful responses in the cache via res.json override", () => {
    const req = makeReq("POST", "/search/exact", { criteria: { a: 1 } });
    const { res } = makeRes();
    const next = vi.fn();

    responseCacheMiddleware(req, res, next);
    // Simulate handler calling res.json
    (res.json as ReturnType<typeof vi.fn>)([{ id: "abc" }]);

    const key = buildCacheKey(req);
    expect(getCachedResponse(key)).toEqual([{ id: "abc" }]);
  });

  it("should NOT cache error responses (4xx/5xx)", () => {
    const req = makeReq("GET", "/entities/missing", {});
    const { res } = makeRes();
    res.statusCode = 404;
    const next = vi.fn();

    responseCacheMiddleware(req, res, next);
    (res.json as ReturnType<typeof vi.fn>)({ error: "Not found." });

    const key = buildCacheKey(req);
    expect(getCachedResponse(key)).toBeNull();
  });

  it("should serve the same cached data on a second identical request", () => {
    const req = makeReq("GET", "/entities/42", {});
    const next = vi.fn();

    // First request — populates cache
    const { res: res1 } = makeRes();
    responseCacheMiddleware(req, res1, next);
    (res1.json as ReturnType<typeof vi.fn>)({ id: "42", payload: { x: 1 } });

    // Second request — should be served from cache
    const { res: res2, jsonSpy: jsonSpy2 } = makeRes();
    const next2 = vi.fn();
    responseCacheMiddleware(req, res2, next2);

    expect(next2).not.toHaveBeenCalled();
    expect(jsonSpy2).toHaveBeenCalledWith({ id: "42", payload: { x: 1 } });
  });

  it("should produce identical cache keys regardless of JSON object key order", () => {
    const reqA = makeReq("POST", "/search/exact", { criteria: { b: 2, a: 1 }, limit: 10 });
    const reqB = makeReq("POST", "/search/exact", { limit: 10, criteria: { a: 1, b: 2 } });
    expect(buildCacheKey(reqA)).toBe(buildCacheKey(reqB));
  });
});
