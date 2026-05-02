import 'dotenv/config';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infrastructure/prisma.js';

export async function buildTestApp(): Promise<FastifyInstance> {
  const app = await createApp();
  await app.ready();
  return app;
}

export async function resetDatabase(): Promise<void> {
  await prisma.idempotencyKey.deleteMany();
  await prisma.order.deleteMany();
}

export async function disconnect(): Promise<void> {
  await prisma.$disconnect();
}

export { prisma };
