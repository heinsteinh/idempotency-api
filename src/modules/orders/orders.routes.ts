import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { OrdersService } from './orders.service.js';

const createOrderSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive(),
});

export const ordersRoutes: FastifyPluginAsync = async fastify => {
  const ordersService = new OrdersService();

  fastify.post('/orders', async (request, reply) => {
    const parsed = createOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: 'Invalid request body.',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const order = await ordersService.createOrder(parsed.data);
      return reply.code(201).send(order);
    } catch (error) {
      request.log.error({ err: error }, 'Error creating order');
      return reply.code(500).send({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An error occurred while creating the order.',
      });
    }
  });
};
