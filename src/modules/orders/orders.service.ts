import { prisma } from '../../infrastructure/prisma.js';

export class OrdersService {
  async createOrder(input: { productId: string; quantity: number }) {
    const pricePerUnit = 5000; // Simulate price retrieval logic
    const amount = pricePerUnit * input.quantity;

    const orderData = {
      productId: input.productId,
      quantity: input.quantity,
      amount,
    };

    // Simulate order creation logic
    const order = await prisma.order.create({
      data: {
        ...orderData,
      },
    });
    return {
      id: order.id,
      productId: order.productId,
      quantity: order.quantity,
      amount: order.amount,
      createdAt: order.createdAt,
    };
  }
}
