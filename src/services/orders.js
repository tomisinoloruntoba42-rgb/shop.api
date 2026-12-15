const prisma = require('../db');
const { notifyOrderPaid } = require('./notifications');

// Puts an order's items back into stock. `client` is prisma or a transaction.
async function restockItems(client, orderId) {
  const items = await client.orderItem.findMany({ where: { orderId } });
  for (const item of items) {
    await client.product.update({
      where: { id: item.productId },
      data: { stock: { increment: item.quantity } },
    });
  }
}

// Cancels a PENDING order and puts its stock back. Safe to call twice.
async function cancelOrder(orderId) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    if (count === 0) return false;
    await restockItems(tx, orderId);
    return true;
  });
}

// Marks an order PAID only if Paystack says the payment succeeded for the right amount.
// Used by both the webhook and the manual verify route. Safe to call twice.
async function confirmPayment(order, paystackData) {
  if (paystackData.status !== 'success') return false;

  if (paystackData.amount !== order.total || paystackData.currency !== 'NGN') {
    console.warn(`Payment mismatch on order ${order.id}: paid ${paystackData.amount} ${paystackData.currency}, expected ${order.total} NGN`);
    return false;
  }

  if (order.status === 'CANCELLED') {
    console.warn(`Payment received for CANCELLED order ${order.id}: needs a manual refund`);
    return false;
  }

  const { count } = await prisma.order.updateMany({
    where: { id: order.id, status: 'PENDING' },
    data: { status: 'PAID' },
  });
  // Only the request that actually flipped the order to PAID sends the email,
  // so the webhook and the manual check can't send it twice
  if (count === 1) notifyOrderPaid(order.id);
  return count === 1;
}

module.exports = { cancelOrder, confirmPayment, restockItems };
