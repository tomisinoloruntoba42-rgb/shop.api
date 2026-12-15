const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../../db');

const listSchema = z.object({
  action: z.string().trim().max(60).optional(),
  actorId: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// Read-only on purpose: there is no route to edit or delete log entries
router.get('/', async (req, res, next) => {
  try {
    const { action, actorId, page, limit } = listSchema.parse(req.query);
    const where = {};
    if (action) where.action = action;
    if (actorId) where.actorId = actorId;

    const [total, data] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    res.json({ data, page, limit, total, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

module.exports = router;
