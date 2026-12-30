# Abyss — Data Engine

A headless, schema-less Data Engine REST API built with Node.js, TypeScript, Express, and PostgreSQL (with `pgvector`). It provides pure storage, retrieval, semantic search, and a full revert engine — with zero domain-specific logic.

## Prerequisites

- Node.js 20+
- PostgreSQL 16+ with the `pgvector` extension

## Setup

```bash
# Install dependencies
npm install

# Create the PostgreSQL database and enable pgvector
psql -U postgres -c "CREATE DATABASE abyss;"
psql -U postgres -d abyss -c "CREATE EXTENSION IF NOT EXISTS vector;"

# Build
npm run build

# Start (tables and indexes are created automatically on first run)
ABYSS_API_KEY="replace-with-strong-random-key" npm start
```

**Environment variables**:

| Variable                    | Default     | Description                                         |
|-----------------------------|-------------|-----------------------------------------------------|
| `ABYSS_API_KEY`             | *(required)*| Bearer / `X-API-Key` secret required on API calls   |
| `HOST`                      | `127.0.0.1` | Bind address (loopback by default)                  |
| `ABYSS_ALLOWED_HOSTS`       | *(empty)*   | Comma-separated extra allowed `Host` headers        |
| `PGHOST`                    | `localhost` | PostgreSQL host                                     |
| `PGPORT`                    | `5432`      | PostgreSQL port                                     |
| `PGUSER`                    | `postgres`  | PostgreSQL user                                     |
| `PGPASSWORD`                | *(empty)*   | PostgreSQL password                                 |
| `PGDATABASE`                | `abyss`     | PostgreSQL database name                            |
| `PORT`                      | `3000`      | HTTP server port                                    |
| `RESPONSE_CACHE_TTL_HOURS`  | `1`         | How long to cache API responses (in hours)          |

> **Security Note (PostgreSQL Authentication):** Do not run Abyss against a passwordless `postgres` superuser or `trust` authentication in `pg_hba.conf`. Provision a dedicated, non-superuser PostgreSQL role scoped exclusively to the `abyss` database with strong password authentication (`scram-sha-256`) and pass its credentials via `PGUSER` and `PGPASSWORD` (after enabling the `vector` extension once as an administrator).

## API Endpoints

### CRUD

| Method   | Path              | Description                  |
|----------|-------------------|------------------------------|
| `POST`   | `/entities`       | Create a new entity          |
| `GET`    | `/entities/:id`   | Retrieve an entity by ID     |
| `PUT`    | `/entities/:id`   | Update an entity's payload   |
| `DELETE` | `/entities/:id`   | Soft-delete an entity        |

### Search

| Method | Path               | Body                                      |
|--------|--------------------|--------------------------------------------|
| `POST` | `/search/exact`    | `{ "criteria": {...}, "text": "..." }`     |
| `POST` | `/search/semantic` | `{ "query": "free text", "limit": 10 }`   |

### Ledger & Revert

| Method | Path                   | Description                        |
|--------|------------------------|------------------------------------|
| `GET`  | `/ledger`              | Chronological event history        |
| `POST` | `/revert/:ledger_id`   | Undo a specific ledger action      |

### Cache Management

| Method   | Path                  | Description                                                       |
|----------|-----------------------|-------------------------------------------------------------------|
| `DELETE` | `/cache/embeddings`   | Clear all cached embeddings (use when changing the embedding model) |
| `DELETE` | `/cache/responses`    | Clear all in-memory response cache entries                        |
| `GET`    | `/cache/stats`        | View cache statistics and TTL configuration                       |

### Web UI

Open `http://localhost:3000/` in a browser to view the event ledger table with undo buttons.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — module map, middleware ordering, auth/proxy invariants, and cache/ledger design.
- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, build/test commands, SQL/security conventions, and PR checklist.
