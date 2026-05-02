import { Prisma, PrismaClient } from '../../../generated/prisma/client.js';

export class IdempotencyRepository {
  constructor(private readonly db: PrismaClient | Prisma.TransactionClient) {}

  async findByKey(params: { key: string; method: string; route: string }) {
    return this.db.idempotencyKey.findUnique({
      where: {
        key_method_route: {
          key: params.key,
          method: params.method,
          route: params.route,
        },
      },
    });
  }

  async createProcessing(params: {
    key: string;
    method: string;
    route: string;
    requestHash: string;
    expiresAt: Date;
    lockedUntil: Date;
  }) {
    return this.db.idempotencyKey.create({
      data: {
        key: params.key,
        method: params.method,
        route: params.route,
        requestHash: params.requestHash,
        expiresAt: params.expiresAt,
        lockedUntil: params.lockedUntil,
        status: 'PROCESSING',
      },
    });
  }

  async takeoverStaleLock(params: { id: string; newLockedUntil: Date }): Promise<boolean> {
    const result = await this.db.idempotencyKey.updateMany({
      where: {
        id: params.id,
        status: 'PROCESSING',
        lockedUntil: { lt: new Date() },
      },
      data: { lockedUntil: params.newLockedUntil },
    });
    return result.count === 1;
  }

  async markCompleted(params: { id: string; responseStatus: number; responseBody: unknown }) {
    return this.db.idempotencyKey.update({
      where: {
        id: params.id,
      },
      data: {
        status: 'COMPLETED',
        responseStatus: params.responseStatus,
        responseBody: params.responseBody as Prisma.InputJsonValue,
        lockedUntil: null,
      },
    });
  }

  async markFailed(params: { id: string; responseStatus: number; responseBody: unknown }) {
    return this.db.idempotencyKey.update({
      where: { id: params.id },
      data: {
        status: 'FAILED',
        responseStatus: params.responseStatus,
        responseBody: params.responseBody as Prisma.InputJsonValue,
        lockedUntil: null,
      },
    });
  }

  async updateResult(params: {
    key: string;
    method: string;
    route: string;
    responseStatus: number;
    responseBody: unknown;
  }) {
    return this.db.idempotencyKey.update({
      where: {
        key_method_route: {
          key: params.key,
          method: params.method,
          route: params.route,
        },
      },
      data: {
        status: 'COMPLETED',
        responseStatus: params.responseStatus,
        responseBody: params.responseBody as Prisma.InputJsonValue,
      },
    });
  }
}
