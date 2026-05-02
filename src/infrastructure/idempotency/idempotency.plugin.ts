import fp from 'fastify-plugin';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../prisma.js';
import { hashRequestBody } from './hash.js';
import { IdempotencyRepository } from './idempotency.repository.js';

declare module 'fastify' {
  interface FastifyRequest {
    idempotency?: {
      key: string;
      requestHash: string;
      recordId: string;
    };
  }
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const PROCESSING_LOCK_MS = 2 * 60 * 1000;

function getRoutePattern(request: FastifyRequest): string {
  return request.routeOptions.url ?? request.url;
}

async function resolveIdempotency(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.method !== 'POST') {
    return;
  }

  const key = request.headers['idempotency-key'];

  if (!key || Array.isArray(key)) {
    reply.code(400).send({
      error: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'Idempotency-Key header is required for this operation.',
    });
    return;
  }

  if (key.length < 8 || key.length > 255) {
    reply.code(400).send({
      error: 'INVALID_IDEMPOTENCY_KEY',
      message: 'Idempotency-Key must be between 8 and 255 characters.',
    });
    return;
  }

  const method = request.method;
  const route = getRoutePattern(request);
  const requestHash = hashRequestBody(request.body);

  const repository = new IdempotencyRepository(prisma);

  try {
    const existing = await repository.findByKey({
      key,
      method,
      route,
    });

    if (existing) {
      if (existing.expiresAt < new Date()) {
        reply.code(409).send({
          error: 'IDEMPOTENCY_KEY_EXPIRED',
          message: 'This Idempotency-Key has expired. Use a new key.',
        });
        return;
      }

      if (existing.requestHash !== requestHash) {
        reply.code(409).send({
          error: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST',
          message: 'This Idempotency-Key was already used with a different request body.',
        });
        return;
      }

      if (existing.status === 'COMPLETED' || existing.status === 'FAILED') {
        reply.code(existing.responseStatus ?? 200).send(existing.responseBody);
        return;
      }

      if (existing.status === 'PROCESSING') {
        const lockHeldUntil = existing.lockedUntil;
        if (lockHeldUntil && lockHeldUntil >= new Date()) {
          reply.code(409).send({
            error: 'REQUEST_ALREADY_PROCESSING',
            message: 'A request with this Idempotency-Key is already being processed.',
          });
          return;
        }

        const newLockedUntil = new Date(Date.now() + PROCESSING_LOCK_MS);
        const acquired = await repository.takeoverStaleLock({
          id: existing.id,
          newLockedUntil,
        });

        if (!acquired) {
          reply.code(409).send({
            error: 'REQUEST_ALREADY_PROCESSING',
            message: 'A request with this Idempotency-Key is already being processed.',
          });
          return;
        }

        request.log.warn(
          { recordId: existing.id, previousLockedUntil: lockHeldUntil },
          'took over stale idempotency lock',
        );

        request.idempotency = {
          key,
          requestHash,
          recordId: existing.id,
        };
        return;
      }
    }

    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
    const lockedUntil = new Date(Date.now() + PROCESSING_LOCK_MS);

    const created = await repository.createProcessing({
      key,
      method,
      route,
      requestHash,
      expiresAt,
      lockedUntil,
    });

    request.idempotency = {
      key,
      requestHash,
      recordId: created.id,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      reply.code(409).send({
        error: 'IDEMPOTENCY_RACE_CONDITION',
        message: 'Another request with this Idempotency-Key was registered first. Retry shortly.',
      });
      return;
    }

    throw error;
  }
}

async function persistIdempotentResult(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  if (!request.idempotency) {
    return payload;
  }

  const recordId = request.idempotency.recordId;
  const statusCode = reply.statusCode;
  const responseBody = parseIfJsonString(payload);

  const repository = new IdempotencyRepository(prisma);

  try {
    if (statusCode >= 200 && statusCode < 400) {
      await repository.markCompleted({
        id: recordId,
        responseStatus: statusCode,
        responseBody,
      });
    } else {
      await repository.markFailed({
        id: recordId,
        responseStatus: statusCode,
        responseBody,
      });
    }
  } catch (error) {
    request.log.error({ err: error, recordId }, 'failed to persist idempotency result');
  }

  return payload;
}

function parseIfJsonString(payload: unknown): unknown {
  if (typeof payload !== 'string') {
    return payload;
  }
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

export const idempotencyPlugin: FastifyPluginAsync = fp(async app => {
  app.addHook('preHandler', resolveIdempotency);
  app.addHook('onSend', persistIdempotentResult);
});
