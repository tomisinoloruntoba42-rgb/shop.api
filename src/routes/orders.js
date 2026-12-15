const router = require('express').Router();
const prisma = require('../db');
const { verifyToken } = require('../middleware/auth');
const { AppError } = require('../errors');
const { cancelOrder, confirmPayment } = require('../services/orders');
const { verifyTransaction } = require('../paystack');

const STAFF = ['SUPPORT', 'ADMIN', 'SUPER_ADMIN'];
const withItems = {
  items: { include: { product: { select: { id: true, name: true, imageUrl: true } } } },
};

router.use(verifyToken);

// Ownership check: someone else's order looks exactly like an order that doesn't exist
async function loadOwnOrder(req) {
  const order = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!order || order.userId !== req.user.id) throw new AppError(404, 'Order not found');
  return order;
}

// Must come before '/:id'
router.get('/my-orders', async (req, res, next) => {
  try {
    const orders = await prisma.order.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      include: withItems,
    });
    res.json({ data: orders });
  } catch (err) { next(err); }
});

// Owner, or staff
router.get('/:id', async (req, res, next) => {
  try {
    const order = await prisma.order.findUnique({ where: { id: req.params.id }, include: withItems });
    const allowed = order && (order.userId === req.user.id || STAFF.includes(req.user.role));
    if (!allowed) throw new AppError(404, 'Order not found');
    res.json({ data: order });
  } catch (err) { next(err); }
});

router.post('/:id/cancel', async (req, res, next) => {
  try {
    const order = await loadOwnOrder(req);
    if (order.status !== 'PENDING') throw new AppError(409, 'Only unpaid orders can be cancelled');
    await cancelOrder(order.id);
    res.json({ status: 'CANCELLED' });
  } catch (err) { next(err); }
});

// Asks Paystack directly whether this order was paid. Useful in local development,
// where Paystack's webhook can't reach your computer.
router.post('/:id/verify-payment', async (req, res, next) => {
  try {
    const order = await loadOwnOrder(req);
    if (order.status === 'PENDING') {
      try {
        const data = await verifyTransaction(order.paymentRef);
        await confirmPayment(order, data);
      } catch (err) {
        if (!(err instanceof AppError)) throw err; // Paystack has no record yet: still unpaid
      }
    }
    const fresh = await prisma.order.findUnique({ where: { id: order.id } });
    res.json({ status: fresh.status, paid: fresh.status === 'PAID' });
  } catch (err) { next(err); }
});

module.exports = router;
