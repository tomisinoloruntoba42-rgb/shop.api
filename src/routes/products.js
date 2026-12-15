const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../db');
const { verifyToken, requireRole } = require('../middleware/auth');
const { getRatings, noRating } = require('../services/reviews');
const { audit } = require('../audit');

// Support staff are deliberately excluded: they cannot change store pricing.
const adminOnly = [verifyToken, requireRole('ADMIN', 'SUPER_ADMIN')];

// price is in the smallest currency unit (kobo/cents), always a whole number
const productSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(1).max(5000),
  price: z.number().int().min(0),
  stock: z.number().int().min(0).default(0),
  imageUrl: z.string().url().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

const listQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc']).default('newest'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const sorts = {
  newest: { createdAt: 'desc' },
  price_asc: { price: 'asc' },
  price_desc: { price: 'desc' },
};

// Public: browse, search, filter, paginate
router.get('/', async (req, res, next) => {
  try {
    const { q, categoryId, minPrice, maxPrice, sort, page, limit } = listQuerySchema.parse(req.query);

    const where = { isActive: true };
    if (categoryId) where.categoryId = categoryId;
    if (minPrice !== undefined || maxPrice !== undefined) {
      where.price = {};
      if (minPrice !== undefined) where.price.gte = minPrice;
      if (maxPrice !== undefined) where.price.lte = maxPrice;
    }
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, data] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        orderBy: sorts[sort],
        skip: (page - 1) * limit,
        take: limit,
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    const ratings = await getRatings(data.map((p) => p.id));
    const withRatings = data.map((p) => ({ ...p, rating: ratings.get(p.id) ?? noRating }));

    res.json({ data: withRatings, page, limit, total, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

// Public: single product
router.get('/:id', async (req, res, next) => {
  try {
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, isActive: true },
      include: { category: { select: { id: true, name: true } } },
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    const ratings = await getRatings([product.id]);
    res.json({ data: { ...product, rating: ratings.get(product.id) ?? noRating } });
  } catch (err) { next(err); }
});

// Admin only
router.post('/', adminOnly, async (req, res, next) => {
  try {
    const data = productSchema.parse(req.body);
    const product = await prisma.product.create({ data });
    audit(req, 'product.create', { productId: product.id, name: product.name, price: product.price, stock: product.stock });
    res.status(201).json({ data: product });
  } catch (err) { next(err); }
});

router.put('/:id', adminOnly, async (req, res, next) => {
  try {
    const data = productSchema.partial().parse(req.body);
    const before = await prisma.product.findUnique({ where: { id: req.params.id } });
    const product = await prisma.product.update({ where: { id: req.params.id }, data });

    // Record what changed. Price and visibility changes are the ones worth being able to trace.
    const changes = {};
    for (const key of Object.keys(data)) {
      if (before && before[key] !== product[key]) changes[key] = [before[key], product[key]];
    }
    if (Object.keys(changes).length > 0) {
      const action = changes.isActive ? (product.isActive ? 'product.restore' : 'product.hide') : 'product.update';
      audit(req, action, { productId: product.id, name: product.name, changes });
    }
    res.json({ data: product });
  } catch (err) { next(err); }
});

// "Delete" hides the product instead of removing the row, so old orders keep their history.
router.delete('/:id', adminOnly, async (req, res, next) => {
  try {
    const product = await prisma.product.update({ where: { id: req.params.id }, data: { isActive: false } });
    audit(req, 'product.hide', { productId: product.id, name: product.name });
    res.status(204).end();
  } catch (err) { next(err); }
});

module.exports = router;
