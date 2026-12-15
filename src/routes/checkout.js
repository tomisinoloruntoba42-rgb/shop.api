const router = require('express').Router();
const crypto = require('crypto');
const { z } = require('zod');
const prisma = require('../db');
const { shippingSchema } = require('../schemas');
const { verifyToken } = require('../middleware/auth');
const { AppError } = require('../errors');
const { initializeTransaction } = require('../paystack');
const { cancelOrder } = require('../services/orders');
const { frontendUrl } = require('../config');

// The client sends ONLY product ids and quantities. Prices always come from our database.
const checkoutSchema = z.object({
  items: z
    .array(z.object({
      productId: z.string().min(1),
      quantity: z.number().int().min(1).max(100),
    }))
    .min(1)
    .max(50),
  // Send either a saved addressId or the shipping details directly
  addressId: z.string().min(1).optional(),
  shippingInfo: shippingSchema.optional(),
});

const MAX_ORDER_TOTAL = 2_000_000_000; // stays inside the database Int column

router.post('/', verifyToken, async (req, res, next) => {
  try {
    const { items, addressId, shippingInfo: inlineShipping } = checkoutSchema.parse(req.body);
    if (Boolean(addressId) === Boolean(inlineShipping)) {
      throw new AppError(400, 'Provide either addressId or shippingInfo');
    }

    // The address is copied into the order, so later edits never change past orders
    let shippingInfo = inlineShipping;
    if (addressId) {
      const saved = await prisma.address.findFirst({ where: { id: addressId, userId: req.user.id } });
      if (!saved) throw new AppError(404, 'Address not found');
      shippingInfo = {
        fullName: saved.fullName, phone: saved.phone,
        address: saved.address, city: saved.city, state: saved.state,
      };
    }

    // Merge duplicate lines for the same product
    const quantities = new Map();
    for (const { productId, quantity } of items) {
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }
    const ids = [...quantities.keys()];
    const paymentRef = `ord_${crypto.randomUUID().replace(/-/g, '')}`;

    // One transaction: check products, reserve stock, create the order.
    // If anything throws, everything is rolled back.
    const order = await prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({ where: { id: { in: ids }, isActive: true } });
      if (products.length !== ids.length) {
        throw new AppError(400, 'One or more products are unavailable');
      }

      let total = 0;
      const orderItems = [];
      for (const product of products) {
        const quantity = quantities.get(product.id);

        // Only succeeds if enough stock is still left, so two buyers can't oversell the last item
        const { count } = await tx.product.updateMany({
          where: { id: product.id, stock: { gte: quantity } },
          data: { stock: { decrement: quantity } },
        });
        if (count === 0) throw new AppError(409, `Not enough stock for "${product.name}"`);

        total += product.price * quantity;
        orderItems.push({ productId: product.id, quantity, unitPrice: product.price });
      }
      if (total > MAX_ORDER_TOTAL) throw new AppError(400, 'Order total is too large');

      return tx.order.create({
        data: { userId: req.user.id, total, paymentRef, shippingInfo, items: { create: orderItems } },
        include: { items: true },
      });
    });

    // Talk to Paystack AFTER the database transaction has committed
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    let payment;
    try {
      payment = await initializeTransaction({
        email: user.email,
        amount: order.total,
        reference: paymentRef,
        metadata: { orderId: order.id },
        callbackUrl: `${frontendUrl}/orders/${order.id}`, // Paystack sends the customer back here
      });
    } catch (err) {
      await cancelOrder(order.id); // release the reserved stock
      throw err;
    }

    res.status(201).json({ order, paymentUrl: payment.authorization_url });
  } catch (err) { next(err); }
});

module.exports = router;
