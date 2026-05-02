# idempotency-api

A small Fastify + Prisma + Postgres service that demonstrates how to implement
**idempotent POST endpoints** using an `Idempotency-Key` header — the same
pattern used by Stripe, AWS, and most payment APIs to make retries safe.

The repository is intentionally small so it can be read end-to-end in a sitting:
one route (`POST /api/v1/orders`), one Fastify plugin that does all the
idempotency work, one repository, one Prisma model.

---

## What the API does

`POST /api/v1/orders` creates an order. Every POST **must** carry an
`Idempotency-Key` header (8–255 chars). The Fastify plugin in
[`src/infrastructure/idempotency/idempotency.plugin.ts`](src/infrastructure/idempotency/idempotency.plugin.ts)
runs as a `preHandler` hook and:

1. Validates the header (rejects missing / too short / too long with `400`).
2. Hashes the request body with a stable, key-order-independent serializer
   ([`hash.ts`](src/infrastructure/idempotency/hash.ts)) so `{a:1,b:2}` and
   `{b:2,a:1}` produce the same hash.
3. Looks up `(key, method, route)` in the `IdempotencyKey` table.
4. Decides what to do based on the existing record:

| Existing row state                                  | Response                                                |
| --------------------------------------------------- | ------------------------------------------------------- |
| none                                                | inserts a `PROCESSING` row, hands off to the route     |
| `PROCESSING` AND `lockedUntil >= now`               | `409 REQUEST_ALREADY_PROCESSING`                        |
| `PROCESSING` AND `lockedUntil < now` (stale lock)   | atomically takes over the lock, re-runs the handler     |
| `COMPLETED` / `FAILED`                              | replays the cached `responseStatus` + `responseBody`    |
| `requestHash` differs                               | `409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST`     |
| `expiresAt < now`                                   | `409 IDEMPOTENCY_KEY_EXPIRED`                           |
| concurrent insert (P2002)                           | `409 IDEMPOTENCY_RACE_CONDITION`                        |

The TTL is 24 hours and the in-flight processing lock is 2 minutes (see the
constants at the top of the plugin). After the handler finishes, an `onSend`
hook persists the response back to the row (`PROCESSING → COMPLETED` or
`PROCESSING → FAILED`) so the next retry hits the cached-replay branch.

**Stale-lock recovery**: if a handler crashes before `onSend` fires (deploy
mid-flight, OOM, killed worker), the row stays `PROCESSING` with a
now-expired `lockedUntil`. The next matching retry takes over the lock via a
conditional `UPDATE ... WHERE status='PROCESSING' AND lockedUntil < now()`
and runs the handler again. Two simultaneous takeovers are safe — the
conditional update guarantees only one wins.

---

## Tech stack

- **Runtime**: Node.js (ESM, `"type": "module"`), TypeScript (strict)
- **Web framework**: [Fastify 5](https://fastify.dev/) + `@fastify/sensible`
- **Validation**: [Zod 4](https://zod.dev/)
- **ORM**: [Prisma 7](https://www.prisma.io/) with the new `prisma-client`
  generator (output → `generated/prisma/`) and the `@prisma/adapter-pg`
  driver adapter
- **Database**: PostgreSQL 16 (via Docker Compose)
- **Tests**: [Vitest 4](https://vitest.dev/) — unit tests for the body-hash
  helper plus DB-backed integration tests for the plugin

Project layout:

```
src/
├── app.ts                                  # Fastify app factory
├── main.ts                                 # entry point
├── config/env.ts                           # zod-validated env
├── infrastructure/
│   ├── prisma.ts                           # PrismaClient + pg adapter
│   └── idempotency/
│       ├── hash.ts                         # stableStringify + sha256
│       ├── idempotency.plugin.ts           # preHandler hook (the core)
│       └── idempotency.repository.ts       # DB access for IdempotencyKey
└── modules/
    └── orders/
        ├── orders.routes.ts                # POST /api/v1/orders
        └── orders.service.ts               # writes the Order row
prisma/
├── schema.prisma                           # IdempotencyKey + Order models
└── migrations/
generated/prisma/                           # output of `pnpm db:generate`
tests/
├── helpers/app.ts
├── hash.test.ts
└── idempotency.plugin.test.ts
request.http                                # 9-section REST Client demo
docker-compose.yml                          # local Postgres
```

---

## Prerequisites

- **Node.js** ≥ 20 (anything that supports the `node --import` ESM flow)
- **pnpm** 10 (the repo pins `packageManager` in `package.json`)
- **Docker** (for the local Postgres container)

---

## Quick start

```bash
# 1. install deps
pnpm install

# 2. start Postgres
docker compose up -d

# 3. apply migrations + generate the typed Prisma client
pnpm db:migrate            # creates the schema + runs prisma generate
# (or: pnpm db:generate    # if migrations are already applied)

# 4. run the dev server (tsx watch)
pnpm dev
# → Server is running on http://localhost:3000
```

Confirm it's alive:

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

Create an order:

```bash
curl -X POST http://localhost:3000/api/v1/orders \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: my-first-key-123' \
  -d '{"productId":"sku-1","quantity":2}'
```

Re-run the same `curl` and you'll see the idempotency plugin reject the
duplicate — exactly what you want when a network retry hits your API.

---

## Environment variables

`.env` is loaded automatically (via `dotenv/config`). The schema is enforced
in [`src/config/env.ts`](src/config/env.ts).

| Variable       | Required | Default | Notes                                      |
| -------------- | -------- | ------- | ------------------------------------------ |
| `DATABASE_URL` | yes      | —       | Postgres connection string                 |
| `PORT`         | no       | `3000`  | HTTP port the Fastify server binds to      |

The repo ships a working `.env` for the Dockerized DB:

```
DATABASE_URL="postgresql://app:app@localhost:5432/idempotency_demo?schema=public"
PORT=3000
```

---

## Useful scripts

| Command              | What it does                                                      |
| -------------------- | ----------------------------------------------------------------- |
| `pnpm dev`           | Start Fastify in watch mode via `tsx`                             |
| `pnpm build`         | TypeScript compile to `dist/`                                     |
| `pnpm start`         | Run the built server (`node dist/src/main.js`)                    |
| `pnpm typecheck`     | `tsc --noEmit`                                                    |
| `pnpm test`          | Run the Vitest suite (hits the local Postgres)                    |
| `pnpm test:watch`    | Vitest watch mode                                                 |
| `pnpm db:migrate`    | `prisma migrate dev` — apply / create migrations                  |
| `pnpm db:generate`   | Regenerate the typed client into `generated/prisma/`              |
| `pnpm db:studio`     | Open Prisma Studio (browse rows in your browser)                  |
| `pnpm format`        | Prettier (`--write`)                                              |
| `pnpm format:check`  | Prettier (`--check`)                                              |

---

## Trying it out interactively

[`request.http`](request.http) is a 9-section walkthrough you can run with the
[VS Code REST Client](https://marketplace.visualstudio.com/items?itemName=humao.rest-client)
or the JetBrains HTTP Client. Sections cover:

1. Health check
2. Header validation (missing / too short / too long / invalid body)
3. Happy path — first request creates the order
4. Same key, different body → `IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST`
5. Distinct keys → distinct orders
6. Race condition demo (fire two tabs concurrently)
7. Cached `COMPLETED` replay (with a `psql` seed snippet)
8. Expired record → `IDEMPOTENCY_KEY_EXPIRED`
9. Cleanup (`TRUNCATE` snippet)

---

## Tests

```bash
pnpm test
```

The suite is split between:

- **`tests/hash.test.ts`** — pure unit tests for `stableStringify` and
  `hashRequestBody` (key-order independence, array order preservation,
  sha256 shape).
- **`tests/idempotency.plugin.test.ts`** — DB-backed integration tests that
  cover every branch of the `preHandler`: header validation, first-request
  insertion, in-flight rejection, hash mismatch, cached replay (via seeded
  rows), expiry, and the concurrent-insert race condition.

Tests run against the same Postgres instance the dev server uses.
[`tests/helpers/app.ts`](tests/helpers/app.ts) truncates `IdempotencyKey` and
`Order` between cases. Vitest is configured (`vitest.config.ts`) to use a
single fork so DB-touching tests don't race each other.

---

## Where to look first

If you're new to the codebase, read in this order:

1. [`prisma/schema.prisma`](prisma/schema.prisma) — the `IdempotencyKey` model
   and its `@@unique([key, method, route])` constraint
2. [`src/infrastructure/idempotency/idempotency.plugin.ts`](src/infrastructure/idempotency/idempotency.plugin.ts)
   — the entire idempotency contract lives here
3. [`src/infrastructure/idempotency/hash.ts`](src/infrastructure/idempotency/hash.ts)
   — why the body fingerprint is order-independent
4. [`tests/idempotency.plugin.test.ts`](tests/idempotency.plugin.test.ts)
   — executable spec of every branch above

---

## Cleaning up

```bash
docker compose down          # stop the DB container
docker compose down -v       # …and wipe the volume (drops all data)
```
