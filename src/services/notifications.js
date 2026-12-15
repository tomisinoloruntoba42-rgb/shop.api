const prisma = require('../db');
const { sendEmail } = require('../mailer');
const templates = require('../emails/templates');
const { ownerEmail } = require('../config');

function loadOrder(orderId) {
  return prisma.order.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { name: true, email: true } },
      items: { include: { product: { select: { name: true } } } },
    },
  });
}

// Each function below returns a promise that never fails, so callers can fire it
// without waiting. A broken email must never break a payment or an order update.
async function toCustomer(label, orderId, template) {
  try {
    const order = await loadOrder(orderId);
    if (!order) return;
    await sendEmail({ to: order.user.email, ...template(order) });
  } catch (err) {
    console.error(`Email "${label}" failed:`, err.message);
  }
}

async function notifyOrderPaid(orderId) {
  await toCustomer('order paid', orderId, templates.orderPaid);
  if (!ownerEmail) return;
  try {
    const order = await loadOrder(orderId);
    if (order) await sendEmail({ to: ownerEmail, ...templates.ownerNewOrder(order) });
  } catch (err) {
    console.error('Email "owner alert" failed:', err.message);
  }
}

const notifyOrderShipped = (orderId) => toCustomer('order shipped', orderId, templates.orderShipped);
const notifyOrderDelivered = (orderId) => toCustomer('order delivered', orderId, templates.orderDelivered);
const notifyOrderRefunded = (orderId) => toCustomer('order refunded', orderId, templates.orderRefunded);

module.exports = { notifyOrderPaid, notifyOrderShipped, notifyOrderDelivered, notifyOrderRefunded };
