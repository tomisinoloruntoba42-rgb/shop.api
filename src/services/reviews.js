const prisma = require('../db');

const noRating = { average: null, count: 0 };

// Returns Map(productId -> { average, count }) in a single query
async function getRatings(productIds) {
  if (productIds.length === 0) return new Map();
  const rows = await prisma.review.groupBy({
    by: ['productId'],
    where: { productId: { in: productIds } },
    _avg: { rating: true },
    _count: { rating: true },
  });
  return new Map(
    rows.map((r) => [r.productId, { average: Math.round(r._avg.rating * 10) / 10, count: r._count.rating }])
  );
}

module.exports = { getRatings, noRating };
