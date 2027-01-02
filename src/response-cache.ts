import { createHash } from "crypto";
import type { Request, Response, NextFunction } from "express";

interface CacheEntry {
  data: unknown;
  expiresAt: number;
  bytes: number;
}

export const MAX_RESPONSE_CACHE_ENTRIES = 1000;
export const MAX_RESPONSE_CACHE_ENTRY_BYTES = 256 * 1024;
export const MAX_RESPONSE_CACHE_TOTAL_BYTES = 32 * 1024 * 1024;
const store = new Map<string, CacheEntry>();
let totalBytes = 0;

export function getResponseCacheTTLMs(): number {
  const hours = Number(process.env.RESPONSE_CACHE_TTL_HOURS ?? "1");
  const validHours = Number.isFinite(hours) && hours > 0 ? hours : 1;
  return validHours * 60 * 60 * 1000;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalizeJson(record[key]);
    }
    return sorted;
  }
  return value;
}

export function buildCacheKey(req: Request): string {
  const normalized = {
    method: req.method,
    path: `${req.baseUrl || ""}${req.path}`,
    body: canonicalizeJson(req.body as unknown),
  };
  return createHash("sha256").update(JSON.stringify(normalized), "utf8").digest("hex");
}

export function getCachedResponse(key: string): unknown | null {
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    totalBytes -= entry.bytes;
    store.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedResponse(key: string, data: unknown): void {
  const serialized = JSON.stringify(data);
  if (serialized === undefined) return;
  const entryBytes = Buffer.byteLength(serialized, "utf8");
  if (entryBytes > MAX_RESPONSE_CACHE_ENTRY_BYTES) {
    return;
  }
  const existing = store.get(key);
  if (existing) {
    totalBytes -= existing.bytes;
    store.delete(key);
  }
  while (
    (store.size >= MAX_RESPONSE_CACHE_ENTRIES ||
      totalBytes + entryBytes > MAX_RESPONSE_CACHE_TOTAL_BYTES) &&
    store.size > 0
  ) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = store.get(oldestKey);
    if (oldest) {
      totalBytes -= oldest.bytes;
    }
    store.delete(oldestKey);
  }
  store.set(key, {
    data,
    expiresAt: Date.now() + getResponseCacheTTLMs(),
    bytes: entryBytes,
  });
  totalBytes += entryBytes;
}

export function clearResponseCache(): { deleted: number } {
  const count = store.size;
  store.clear();
  totalBytes = 0;
  return { deleted: count };
}

export function getResponseCacheStats(): { size: number; bytes: number; ttlHours: number } {
  return {
    size: store.size,
    bytes: totalBytes,
    ttlHours: getResponseCacheTTLMs() / (60 * 60 * 1000),
  };
}

export function responseCacheMiddleware(req: Request, res: Response, next: NextFunction): void {
  const key = buildCacheKey(req);
  const cached = getCachedResponse(key);
  if (cached !== null) {
    res.json(cached);
    return;
  }

  const originalJson = res.json.bind(res) as typeof res.json;
  res.json = function (body?: unknown) {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      setCachedResponse(key, body);
    }
    return originalJson(body);
  } as typeof res.json;

  next();
}
