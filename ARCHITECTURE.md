# Architecture

Abyss is a headless, schema-less REST data engine built with Node.js, TypeScript, Express 5, and PostgreSQL (`pgvector`). It provides JSON entity CRUD, exact and semantic vector search, an immutable operation ledger with single-step revert, and embedding/response caching.

## Module Map

| Path | Responsibility |
| --- | --- |
| `src/server.ts` | Loads config, initializes database schema (`src/db.ts`), binds Express app to `HOST` (`127.0.0.1`) and `PORT` (`3000`). |
| `src/app.ts` | Configures middleware in strict order: HTTP security headers, `Host` allowlist, cross-site (`Sec-Fetch-Site` / `Origin`) rejection, static UI (`public/`), `/health`, API key / local-CSRF auth (`Authorization: Bearer` or `X-API-Key`), JSON parser (`10mb`), route mounts, and sanitized error handler. |
| `src/db.ts` | PostgreSQL pool management, automatic DDL bootstrap (tables, `pgvector` extension, indexes), and query helpers. |
| `src/routes/entities.ts` | `POST /entities`, `GET /entities/:id`, `PUT /entities/:id`, `DELETE /entities/:id` (soft delete). Writes ledger entries atomically. |
| `src/routes/search.ts` | `POST /search/exact` (JSONB/text criteria) and `POST /search/semantic` (vector similarity via embeddings). |
| `src/routes/ledger.ts` | `GET /ledger` chronological event history and `POST /revert/:ledger_id` undo engine. |
| `src/routes/cache.ts` | `GET /cache/stats`, `DELETE /cache/embeddings`, `DELETE /cache/responses`. |
| `src/embeddings.ts` | Local embedding generation via `@huggingface/transformers`. |
| `src/embedding-cache.ts` | Persistent/cached embedding lookup keyed by input text to avoid recomputation. |
| `src/response-cache.ts` | In-memory response cache with TTL controlled by `RESPONSE_CACHE_TTL_HOURS` (default `1`). |
| `src/types.ts` | Shared TypeScript interfaces for entities, ledger entries, and API payloads. |
| `public/index.html` | Static ledger viewer sending `Authorization: Bearer <key>` from `sessionStorage`. |

## Request & Auth Invariants

- **Default bind**: `127.0.0.1:3000`.
- **Host & CSRF guard**: Only `localhost`, `127.0.0.1`, `[::1]`, `::1`, and entries in `ABYSS_ALLOWED_HOSTS` are accepted; cross-site `Origin` or `Sec-Fetch-Site` requests return `403`.
- **API key enforcement**: When `ABYSS_API_KEY` is set, every non-`/health` API route requires constant-time (`crypto.timingSafeEqual` over SHA-256) matching `Authorization: Bearer` or `X-API-Key`.
- **Fail-closed proxied access**: When `ABYSS_API_KEY` is unset, non-loopback peers or requests carrying reverse-proxy headers (`x-forwarded-for`, `x-forwarded-host`, `x-real-ip`, `forwarded`, `via`) return `401`.
- **Key env vars**: `ABYSS_API_KEY`, `ABYSS_ALLOW_UNAUTHENTICATED_LOCAL`, `ABYSS_ALLOWED_HOSTS`, `HOST`, `PORT`, `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `RESPONSE_CACHE_TTL_HOURS`.
