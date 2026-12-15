const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../../db');
const { AppError } = require('../../errors');

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// Unlike the public list, this also shows hidden (deleted) products so they can be restored
// with PUT /products/:id and { "isActive": true }.
router.get('/', async (req, res, next) => {
  try {
    const { q, active, page, limit } = listSchema.parse(req.query);
    const where = {};
    if (active) where.isActive = active === 'true';
    if (q) where.name = { contains: q, mode: 'insensitive' };

    const [total, data] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);
    res.json({ data, page, limit, total, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

// One product, hidden or not (the public route only returns visible ones)
router.get('/:id', async (req, res, next) => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      include: { category: { select: { id: true, name: true } } },
    });
    if (!product) throw new AppError(404, 'Product not found');
    res.json({ data: product });
  } catch (err) { next(err); }
});

module.exports = router;
