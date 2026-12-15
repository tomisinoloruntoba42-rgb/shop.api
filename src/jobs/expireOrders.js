const prisma = require('../db');
const { cancelOrder } = require('../services/orders');
const { orderExpiryMinutes } = require('../config');

// Unpaid orders hold stock. Release it so abandoned checkouts can't lock up your inventory.
async function expireStaleOrders() {
  const cutoff = new Date(Date.now() - orderExpiryMinutes * 60 * 1000);
  const stale = await prisma.order.findMany({
    where: { status: 'PENDING', createdAt: { lt: cutoff } },
    select: { id: true },
    take: 100,
  });
  for (const { id } of stale) await cancelOrder(id);
  if (stale.length) console.log(`Cancelled ${stale.length} unpaid order(s)`);
}

function startExpiryJob() {
  const run = () => expireStaleOrders().catch((e) => console.error('Expiry job failed:', e.message));
  setInterval(run, 5 * 60 * 1000).unref();
  run();
}

module.exports = { startExpiryJob, expireStaleOrders };
