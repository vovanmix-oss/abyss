# Contributing

## Local Setup

- Runtime: Node.js `>=20`, PostgreSQL `>=16` with `pgvector`.
- Install: `npm install`
- Unit tests use `tests/helpers/mock-pool.ts` and do not require a running PostgreSQL instance.

## Verification Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm run build       # tsc -> dist/
```

Watch mode and local server:

```bash
npm run test:watch
ABYSS_API_KEY="dev-secret-key" npm run dev
```

CI workflow (`.github/workflows/ci.yml`) runs typecheck and tests.

## Conventions

- Preserve Express middleware ordering in `src/app.ts` (security headers -> `Host` -> CSRF -> static -> `/health` -> auth -> JSON -> routers -> error handler).
- Keep all mutating entity operations paired with ledger records so `POST /revert/:ledger_id` stays consistent.
- Use parameterized SQL queries (`$1`, `$2`, ...) in `src/db.ts` and all routes; never interpolate user values into SQL strings.
- Update `public/index.html` auth header handling whenever changing API authentication rules.
- Add tests under `tests/` (or `tests/routes/`) using `tests/helpers/mock-pool.ts`.

## Pull Request Checklist

1. `npm run typecheck` exits `0`.
2. `npm test` passes all test suites.
3. `npm run build` succeeds cleanly.
4. Security-sensitive middleware changes include coverage in `tests/security.test.ts`.
