const { Router } = require('express');
const { z } = require('zod');
const prisma = require('../db');
const { verifyToken } = require('../middleware/auth');
const { AppError } = require('../errors');
const { getRatings, noRating } = require('../services/reviews');
const { audit } = require('../audit');

const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional(),
});

const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

// A review only counts if the order was actually paid and not refunded or cancelled
const PURCHASED_STATUSES = ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'];

// Show first names only, so customers' full names and emails stay private
const publicReview = (r) => ({
  id: r.id,
  rating: r.rating,
  comment: r.comment,
  createdAt: r.createdAt,
  reviewer: r.user.name.split(' ')[0],
});

// ---- Mounted at /products/:productId/reviews ----
const productReviews = Router({ mergeParams: true });

async function loadActiveProduct(productId) {
  const product = await prisma.product.findFirst({ where: { id: productId, isActive: true } });
  if (!product) throw new AppError(404, 'Product not found');
  return product;
}

// Public
productReviews.get('/', async (req, res, next) => {
  try {
    const { productId } = req.params;
    const { page, limit } = listSchema.parse(req.query);
    await loadActiveProduct(productId);

    const [total, rows, ratings] = await Promise.all([
      prisma.review.count({ where: { productId } }),
      prisma.review.findMany({
        where: { productId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { name: true } } },
      }),
      getRatings([productId]),
    ]);

    res.json({
      rating: ratings.get(productId) ?? noRating,
      data: rows.map(publicReview),
      page, limit, total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) { next(err); }
});

// Verified buyers only, one review per product
productReviews.post('/', verifyToken, async (req, res, next) => {
  try {
    const { productId } = req.params;
    const { rating, comment } = reviewSchema.parse(req.body);
    await loadActiveProduct(productId);

    const bought = await prisma.orderItem.findFirst({
      where: { productId, order: { userId: req.user.id, status: { in: PURCHASED_STATUSES } } },
      select: { id: true },
    });
    if (!bought) throw new AppError(403, 'Only customers who bought this product can review it');

    const existing = await prisma.review.findFirst({ where: { userId: req.user.id, productId } });
    if (existing) throw new AppError(409, 'You have already reviewed this product. Edit your review instead.');

    const review = await prisma.review.create({
      data: { userId: req.user.id, productId, rating, comment },
      include: { user: { select: { name: true } } },
    });
    res.status(201).json({ data: publicReview(review) });
  } catch (err) { next(err); }
});

// ---- Mounted at /reviews ----
const reviewRoutes = Router();
reviewRoutes.use(verifyToken);

// Edit your own review
reviewRoutes.put('/:id', async (req, res, next) => {
  try {
    const data = reviewSchema.partial().parse(req.body);
    if (Object.keys(data).length === 0) throw new AppError(400, 'Nothing to update');

    // Someone else's review looks exactly like one that doesn't exist
    const review = await prisma.review.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!review) throw new AppError(404, 'Review not found');

    const updated = await prisma.review.update({
      where: { id: review.id },
      data,
      include: { user: { select: { name: true } } },
    });
    res.json({ data: publicReview(updated) });
  } catch (err) { next(err); }
});

// Delete your own review. Admins can remove anyone's (moderation).
reviewRoutes.delete('/:id', async (req, res, next) => {
  try {
    const review = await prisma.review.findFirst({ where: { id: req.params.id } });
    const isModerator = ['ADMIN', 'SUPER_ADMIN'].includes(req.user.role);
    if (!review || (review.userId !== req.user.id && !isModerator)) {
      throw new AppError(404, 'Review not found');
    }

    await prisma.review.delete({ where: { id: review.id } });
    if (review.userId !== req.user.id) {
      audit(req, 'review.delete', { reviewId: review.id, authorId: review.userId });
    }
    res.status(204).end();
  } catch (err) { next(err); }
});

module.exports = { productReviews, reviewRoutes };
