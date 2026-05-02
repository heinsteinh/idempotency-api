import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildTestApp, disconnect, prisma, resetDatabase } from './helpers/app.js';
import { hashRequestBody } from '../src/infrastructure/idempotency/hash.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildTestApp();
});

afterAll(async () => {
  await app.close();
  await disconnect();
});

beforeEach(async () => {
  await resetDatabase();
});

const validKey = 'test-key-1234567890';
const validBody = { productId: 'sku-1', quantity: 2 };

function postOrder(opts: {
  key?: string | string[];
  body?: unknown;
  omitKey?: boolean;
}) {
  const headers: Record<string, string | string[]> = {
    'content-type': 'application/json',
  };
  if (!opts.omitKey && opts.key !== undefined) {
    headers['idempotency-key'] = opts.key;
  }
  return app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    headers,
    payload: opts.body ?? validBody,
  });
}

describe('Idempotency plugin – header validation', () => {
  it('rejects POSTs without an Idempotency-Key (400)', async () => {
    const res = await postOrder({ omitKey: true });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('rejects keys shorter than 8 chars (400)', async () => {
    const res = await postOrder({ key: 'short' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
  });

  it('rejects keys longer than 255 chars (400)', async () => {
    const res = await postOrder({ key: 'a'.repeat(256) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
  });

  it('does not enforce idempotency on GET /health', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});

describe('Idempotency plugin – first request', () => {
  it('persists a COMPLETED record after a successful 201 response', async () => {
    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(201);

    const stored = await prisma.idempotencyKey.findUnique({
      where: {
        key_method_route: { key: validKey, method: 'POST', route: '/api/v1/orders' },
      },
    });
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe('COMPLETED');
    expect(stored?.responseStatus).toBe(201);
    expect(stored?.requestHash).toBe(hashRequestBody(validBody));
  });
});

describe('Idempotency plugin – replay semantics', () => {
  it('replays the cached response on retry with the same key + body', async () => {
    const first = await postOrder({ key: validKey });
    expect(first.statusCode).toBe(201);
    const firstOrderId = first.json().id;

    const second = await postOrder({ key: validKey });
    expect(second.statusCode).toBe(201);
    expect(second.json().id).toBe(firstOrderId);

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST when body hash differs', async () => {
    await postOrder({ key: validKey });
    const res = await postOrder({ key: validKey, body: { productId: 'sku-2', quantity: 1 } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST' });
  });

  it('replays the cached response when status is COMPLETED', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'COMPLETED',
        responseStatus: 201,
        responseBody: { id: 'order-cached', productId: 'sku-1', quantity: 2 },
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: 'order-cached' });
  });

  it('replays the cached response when status is FAILED', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'FAILED',
        responseStatus: 422,
        responseBody: { error: 'PRIOR_FAILURE' },
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: 'PRIOR_FAILURE' });
  });

  it('returns 409 IDEMPOTENCY_KEY_EXPIRED when the record is past expiry', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'COMPLETED',
        responseStatus: 201,
        responseBody: { id: 'expired-order' },
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_EXPIRED' });
  });
});

describe('Idempotency plugin – stale lock recovery', () => {
  it('takes over a stale PROCESSING row and runs the handler', async () => {
    const seeded = await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'PROCESSING',
        lockedUntil: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(201);

    const after = await prisma.idempotencyKey.findUnique({ where: { id: seeded.id } });
    expect(after?.status).toBe('COMPLETED');
    expect(after?.responseStatus).toBe(201);
    expect(after?.lockedUntil).toBeNull();

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);
  });

  it('does NOT take over a fresh PROCESSING row (lock still held)', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'PROCESSING',
        lockedUntil: new Date(Date.now() + 60_000),
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'REQUEST_ALREADY_PROCESSING' });

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(0);
  });

  it('rejects stale-lock takeover when the request body differs (hash check fires first)', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: 'a-different-hash-from-the-incoming-body',
        status: 'PROCESSING',
        lockedUntil: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

    const res = await postOrder({ key: validKey });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST' });

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(0);
  });

  it('two concurrent retries against a stale lock: only one wins', async () => {
    await prisma.idempotencyKey.create({
      data: {
        key: validKey,
        method: 'POST',
        route: '/api/v1/orders',
        requestHash: hashRequestBody(validBody),
        status: 'PROCESSING',
        lockedUntil: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

    const [a, b] = await Promise.all([
      postOrder({ key: validKey }),
      postOrder({ key: validKey }),
    ]);

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);

    const rows = await prisma.idempotencyKey.findMany({ where: { key: validKey } });
    expect(rows).toHaveLength(1);

    for (const res of [a, b]) {
      if (res.statusCode === 201) continue;
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('REQUEST_ALREADY_PROCESSING');
    }
  });
});

describe('Idempotency plugin – race conditions', () => {
  it('serializes two concurrent first-time POSTs: exactly one order is created', async () => {
    const [a, b] = await Promise.all([
      postOrder({ key: validKey }),
      postOrder({ key: validKey }),
    ]);

    // Exactly one IdempotencyKey row exists (the unique index held).
    const rows = await prisma.idempotencyKey.findMany({ where: { key: validKey } });
    expect(rows).toHaveLength(1);

    // Exactly one Order row exists — the handler ran exactly once.
    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);

    // Each response is one of the documented branches:
    //   - 201 from the handler that won the race (or its cached replay if the
    //     loser arrived after onSend marked the row COMPLETED)
    //   - 409 REQUEST_ALREADY_PROCESSING (loser saw the in-flight row)
    //   - 409 IDEMPOTENCY_RACE_CONDITION (loser tripped the unique index)
    for (const res of [a, b]) {
      if (res.statusCode === 201) continue;
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(
        /^(REQUEST_ALREADY_PROCESSING|IDEMPOTENCY_RACE_CONDITION)$/,
      );
    }
  });
});
