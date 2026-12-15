const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../../db');
const { AppError } = require('../../errors');
const { refundTransaction } = require('../../paystack');
const { restockItems } = require('../../services/orders');
const { audit } = require('../../audit');
const { notifyOrderShipped, notifyOrderDelivered, notifyOrderRefunded } = require('../../services/notifications');

const STATUSES = ['PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'];

// The only moves staff may make, one step at a time
const NEXT_STATUS = { PAID: 'PROCESSING', PROCESSING: 'SHIPPED', SHIPPED: 'DELIVERED' };

const REFUNDABLE = ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'];
const NOT_YET_SHIPPED = ['PAID', 'PROCESSING']; // stock goes back on the shelf only for these

const listSchema = z.object({
  status: z.enum(STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const statusSchema = z.object({ status: z.enum(['PROCESSING', 'SHIPPED', 'DELIVERED']) });
const refundSchema = z.object({ reason: z.string().trim().max(200).optional() });

const include = {
  user: { select: { id: true, name: true, email: true } },
  items: { include: { product: { select: { id: true, name: true } } } },
};

router.get('/', async (req, res, next) => {
  try {
    const { status, page, limit } = listSchema.parse(req.query);
    const where = status ? { status } : {};
    const [total, data] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where, include,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    res.json({ data, page, limit, total, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const order = await prisma.order.findUnique({ where: { id: req.params.id }, include });
    if (!order) throw new AppError(404, 'Order not found');
    res.json({ data: order });
  } catch (err) { next(err); }
});

// Move an order through PAID -> PROCESSING -> SHIPPED -> DELIVERED
router.patch('/:id/status', async (req, res, next) => {
  try {
    const { status } = statusSchema.parse(req.body);
    const order = await prisma.order.findUnique({ where: { id: req.params.id } });
    if (!order) throw new AppError(404, 'Order not found');

    if (NEXT_STATUS[order.status] !== status) {
      throw new AppError(409, `Cannot move an order from ${order.status} to ${status}`);
    }

    // The status in the WHERE makes this safe if two staff members click at the same moment
    const { count } = await prisma.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status },
    });
    if (count === 0) throw new AppError(409, 'The order was just changed by someone else');

    audit(req, 'order.status', { orderId: order.id, from: order.status, to: status });
    if (status === 'SHIPPED') notifyOrderShipped(order.id);
    if (status === 'DELIVERED') notifyOrderDelivered(order.id);
    res.json({ data: await prisma.order.findUnique({ where: { id: order.id }, include }) });
  } catch (err) { next(err); }
});

// Full refund through Paystack
router.post('/:id/refund', async (req, res, next) => {
  try {
    const { reason } = refundSchema.parse(req.body ?? {});
    const order = await prisma.order.findUnique({ where: { id: req.params.id } });
    if (!order) throw new AppError(404, 'Order not found');
    if (!REFUNDABLE.includes(order.status)) {
      throw new AppError(409, `An order that is ${order.status} cannot be refunded`);
    }

    // Claim the order first so a double click can't send two refunds
    const previous = order.status;
    const claim = await prisma.order.updateMany({
      where: { id: order.id, status: previous },
      data: { status: 'REFUNDED' },
    });
    if (claim.count === 0) throw new AppError(409, 'The order was just changed by someone else');

    try {
      await refundTransaction({ reference: order.paymentRef, note: reason });
    } catch (err) {
      // Paystack refused, so put the order back exactly as it was
      await prisma.order.updateMany({
        where: { id: order.id, status: 'REFUNDED' },
        data: { status: previous },
      });
      throw err;
    }

    const restocked = NOT_YET_SHIPPED.includes(previous);
    if (restocked) await restockItems(prisma, order.id);

    notifyOrderRefunded(order.id);
    audit(req, 'order.refund', { orderId: order.id, amount: order.total, previousStatus: previous, restocked, reason });
    res.json({ status: 'REFUNDED', restocked });
  } catch (err) { next(err); }
});

module.exports = router;
