import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import type { Request, Response } from "express";

const mockPoolQuery = vi.fn().mockResolvedValue({ rows: [] });
const mockClientQuery = vi.fn().mockResolvedValue({ rows: [] });
const mockClientRelease = vi.fn();
const mockPoolConnect = vi.fn().mockResolvedValue({
  query: mockClientQuery,
  release: mockClientRelease,
});

vi.mock("../src/db.js", () => ({
  default: { query: mockPoolQuery, connect: mockPoolConnect },
}));

vi.mock("../src/embedding-cache.js", () => ({
  clearEmbeddingCache: vi.fn().mockResolvedValue({ deleted: 0 }),
  generateEmbeddingCached: vi.fn().mockResolvedValue([0.1, 0.2]),
}));

const { default: app } = await import("../src/app.js");
const { buildCacheKey, clearResponseCache, responseCacheMiddleware } = await import("../src/response-cache.js");

describe("security guards", () => {
  const savedNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    delete process.env.ABYSS_API_KEY;
    delete process.env.ABYSS_ALLOWED_HOSTS;
    clearResponseCache();
    mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
    mockClientRelease.mockReset();
    mockPoolConnect.mockReset().mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  afterEach(() => {
    delete process.env.ABYSS_API_KEY;
    delete process.env.ABYSS_ALLOWED_HOSTS;
    if (savedNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = savedNodeEnv;
    }
  });

  it("blocks DNS rebinding via unrecognized or empty Host header", async () => {
    const res = await request(app).get("/ledger").set("Host", "rebind-attacker.invalid");
    expect(res.status).toBe(403);
    const emptyHost = await request(app).get("/ledger").set("Host", "   ");
    expect(emptyHost.status).toBe(403);
  });

  it("strictly validates Host header port and IPv6 bracket syntax", async () => {
    const invalidHosts = [
      "[::1]evil",
      "[::1]foo",
      "[::1]:",
      "[::1]:abc",
      "[::1]:0",
      "[::1]:65536",
      "::1",
      "localhost:badport",
      "localhost:",
      "localhost:0",
      "localhost:99999",
      "localhost:80:90",
    ];
    for (const host of invalidHosts) {
      const res = await request(app).get("/ledger").set("Host", host);
      expect(res.status, `expected 403 for Host: ${host}`).toBe(403);
    }

    const validIpv6 = await request(app).get("/ledger").set("Host", "[::1]:3000");
    expect(validIpv6.status).toBe(200);
  });

  it("normalizes bare IPv6 entries in ABYSS_ALLOWED_HOSTS to bracketed form", async () => {
    process.env.ABYSS_ALLOWED_HOSTS = "2001:db8::1";
    process.env.ABYSS_API_KEY = "secret-key";

    await request(app)
      .get("/ledger")
      .set("Host", "[2001:db8::1]:8080")
      .set("Authorization", "Bearer secret-key")
      .expect(200);

    await request(app)
      .get("/ledger")
      .set("Host", "2001:db8::1")
      .set("Authorization", "Bearer secret-key")
      .expect(403);
  });

  it("allows configured ABYSS_ALLOWED_HOSTS", async () => {
    process.env.ABYSS_ALLOWED_HOSTS = "app.example.internal";
    process.env.ABYSS_API_KEY = "secret-key";
    const res = await request(app)
      .get("/ledger")
      .set("Host", "app.example.internal:3000")
      .set("Authorization", "Bearer secret-key");
    expect(res.status).toBe(200);
  });

  it("blocks cross-site browser requests via Sec-Fetch-Site", async () => {
    const res = await request(app)
      .post("/revert/1")
      .set("Sec-Fetch-Site", "cross-site");
    expect(res.status).toBe(403);
  });

  it("blocks cross-origin Origin header mismatch", async () => {
    const crossOrigin = "https://" + "external-origin.invalid";
    const res = await request(app)
      .post("/revert/1")
      .set("Origin", crossOrigin);
    expect(res.status).toBe(403);
  });

  it("blocks reverse-proxied loopback bypass when ABYSS_API_KEY is unset", async () => {
    const proxyHeaders: Array<[string, string]> = [
      ["X-Forwarded-For", "198.51.100.10"],
      ["X-Forwarded-Proto", "https"],
      ["CF-Connecting-IP", "198.51.100.11"],
      ["True-Client-IP", "198.51.100.12"],
      ["Forwarded", "for=198.51.100.10"],
    ];
    for (const [header, value] of proxyHeaders) {
      const res = await request(app).get("/ledger").set(header, value);
      expect(res.status, `expected 401 for ${header}`).toBe(401);
    }
  });

  it("enforces ABYSS_API_KEY when configured", async () => {
    process.env.ABYSS_API_KEY = "top-secret-token";
    await request(app).get("/ledger").expect(401);
    await request(app).get("/ledger").set("X-API-Key", "wrong").expect(401);
    await request(app).get("/ledger").set("X-API-Key", "top-secret-token").expect(200);
    await request(app).get("/ledger").set("Authorization", "Bearer top-secret-token").expect(200);
  });

  it("sets HTTP security headers on all responses", async () => {
    const expectedCsp =
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

    const healthRes = await request(app).get("/health").expect(200);
    expect(healthRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(healthRes.headers["x-frame-options"]).toBe("DENY");
    expect(healthRes.headers["content-security-policy"]).toBe(expectedCsp);

    process.env.ABYSS_API_KEY = "secret-key";
    const unauthRes = await request(app).get("/ledger").expect(401);
    expect(unauthRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(unauthRes.headers["x-frame-options"]).toBe("DENY");
    expect(unauthRes.headers["content-security-policy"]).toBe(expectedCsp);
  });

  it("rejects unauthenticated malformed JSON with 401 before body parsing and leaks zero /Users/ paths", async () => {
    process.env.NODE_ENV = "development";
    process.env.ABYSS_API_KEY = "secret-key";

    const missingAuth = await request(app)
      .post("/entities")
      .set("Content-Type", "application/json")
      .send('{"payload": broken-json');

    expect(missingAuth.status).toBe(401);
    expect(missingAuth.body).toEqual({ error: "Unauthorized" });
    expect(missingAuth.text).not.toContain("/Users/");
    expect(missingAuth.text).not.toContain("SyntaxError");

    const wrongAuth = await request(app)
      .post("/entities")
      .set("X-API-Key", "wrong-key")
      .set("Content-Type", "application/json")
      .send('{"payload": broken-json');

    expect(wrongAuth.status).toBe(401);
    expect(wrongAuth.body).toEqual({ error: "Unauthorized" });
    expect(wrongAuth.text).not.toContain("/Users/");
  });

  it("returns sanitized JSON errors for malformed JSON and malformed URIs without leaking stack traces", async () => {
    process.env.NODE_ENV = "development";
    process.env.ABYSS_API_KEY = "secret-key";

    const badJson = await request(app)
      .post("/entities")
      .set("Authorization", "Bearer secret-key")
      .set("Content-Type", "application/json")
      .send('{"payload": broken-json');

    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: "Invalid request." });
    expect(badJson.text).not.toContain("/Users/");
    expect(badJson.text).not.toContain("SyntaxError");

    const badUri = await request(app)
      .get("/entities/%E0%A4%A")
      .set("Authorization", "Bearer secret-key");

    expect(badUri.status).toBe(400);
    expect(badUri.body).toEqual({ error: "Invalid request." });
    expect(badUri.text).not.toContain("/Users/");
    expect(badUri.text).not.toContain("URIError");

    const oversized = await request(app)
      .post("/entities")
      .set("Authorization", "Bearer secret-key")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ payload: { blob: "x".repeat(10 * 1024 * 1024 + 512) } }));

    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: "Payload too large." });
    expect(oversized.text).not.toContain("/Users/");
  });

  it("requires Content-Type: application/json or X-Requested-With: XMLHttpRequest on mutating requests when ABYSS_API_KEY is unset", async () => {
    await request(app).post("/revert/1").expect(403);
    await request(app).delete("/cache/responses").expect(403);
    await request(app)
      .post("/entities")
      .set("Content-Type", "text/plain")
      .send("payload=1")
      .expect(403);

    await request(app)
      .delete("/cache/responses")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(200);

    process.env.ABYSS_API_KEY = "secret-key";
    await request(app)
      .delete("/cache/responses")
      .set("Authorization", "Bearer secret-key")
      .expect(200);
  });

  it("handles missing Content-Type (undefined req.body) cleanly with 400 instead of 500 TypeError", async () => {
    process.env.ABYSS_API_KEY = "secret-key";

    const postEntity = await request(app)
      .post("/entities")
      .set("Authorization", "Bearer secret-key")
      .expect(400);
    expect(postEntity.body.error).toMatch(/payload/i);

    const putEntity = await request(app)
      .put("/entities/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
      .set("Authorization", "Bearer secret-key")
      .expect(400);
    expect(putEntity.body.error).toMatch(/payload/i);

    const exactSearch = await request(app)
      .post("/search/exact")
      .set("Authorization", "Bearer secret-key")
      .expect(400);
    expect(exactSearch.body.error).toMatch(/criteria/i);

    const semanticSearch = await request(app)
      .post("/search/semantic")
      .set("Authorization", "Bearer secret-key")
      .expect(400);
    expect(semanticSearch.body.error).toMatch(/query/i);

    delete process.env.ABYSS_API_KEY;
    const unauthLocalPost = await request(app)
      .post("/entities")
      .set("X-Requested-With", "XMLHttpRequest")
      .expect(400);
    expect(unauthLocalPost.body.error).toMatch(/payload/i);
  });

  it("escapes ILIKE wildcard metacharacters (\\, %, _) in POST /search/exact", async () => {
    await request(app)
      .post("/search/exact")
      .send({ text: "50%_discount\\code" })
      .expect(200);

    expect(mockPoolQuery).toHaveBeenCalledOnce();
    const [sql, params] = mockPoolQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("ILIKE $1 ESCAPE '\\'");
    expect(sql).toContain("LIMIT $2");
    expect(params).toEqual(["%50\\%\\_discount\\\\code%", 100]);
  });

  it("rejects /search/semantic query and /search/exact text exceeding 32768 chars with 400", async () => {
    const oversized = "q".repeat(32_769);

    const semanticRes = await request(app)
      .post("/search/semantic")
      .send({ query: oversized })
      .expect(400);
    expect(semanticRes.body.error).toMatch(/32768/);

    const exactRes = await request(app)
      .post("/search/exact")
      .send({ text: oversized })
      .expect(400);
    expect(exactRes.body.error).toMatch(/32768/);
  });

  it("isolates response-cache entries by req.baseUrl to prevent sub-router collisions", () => {
    const reqA = { method: "GET", baseUrl: "/entities", path: "/stats", body: undefined } as unknown as Request;
    const reqB = { method: "GET", baseUrl: "/cache", path: "/stats", body: undefined } as unknown as Request;

    expect(buildCacheKey(reqA)).not.toBe(buildCacheKey(reqB));

    const jsonA = vi.fn().mockReturnThis();
    const resA = { statusCode: 200, json: jsonA } as unknown as Response;
    const nextA = vi.fn();
    responseCacheMiddleware(reqA, resA, nextA);
    expect(nextA).toHaveBeenCalledOnce();
    (resA.json as ReturnType<typeof vi.fn>)({ source: "entities" });

    const jsonB = vi.fn().mockReturnThis();
    const resB = { statusCode: 200, json: jsonB } as unknown as Response;
    const nextB = vi.fn();
    responseCacheMiddleware(reqB, resB, nextB);
    expect(nextB).toHaveBeenCalledOnce();
    expect(jsonB).not.toHaveBeenCalled();
  });
});
