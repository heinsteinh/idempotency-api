import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { idempotencyPlugin } from './infrastructure/idempotency/idempotency.plugin.js';
import { ordersRoutes } from './modules/orders/orders.routes.js';

export async function createApp() {
  const app = Fastify({
    logger: true,
  });

  app.register(sensible);

  app.get('/health', async () => {
    return {
      status: 'ok',
    };
  });

  app.register(idempotencyPlugin);
  app.register(ordersRoutes, { prefix: '/api/v1' });

  return app;
}
