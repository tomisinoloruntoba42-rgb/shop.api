const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../../db');
const { requireRole } = require('../../middleware/auth');
const { AppError } = require('../../errors');
const { audit } = require('../../audit');

const RANK = { CUSTOMER: 0, SUPPORT: 1, ADMIN: 2, SUPER_ADMIN: 3 };
const ROLES = Object.keys(RANK);

// Never send passwordHash to the client
const safeFields = { id: true, name: true, email: true, role: true, isBanned: true, createdAt: true };

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  role: z.enum(ROLES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

router.get('/', async (req, res, next) => {
  try {
    const { q, role, page, limit } = listSchema.parse(req.query);
    const where = {};
    if (role) where.role = role;
    if (q) {
      where.OR = [
        { email: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
      ];
    }
    const [total, data] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where, select: safeFields,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    res.json({ data, page, limit, total, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

// Ban or unban. Takes effect immediately because verifyToken checks the database on every request.
router.patch('/:id/ban', async (req, res, next) => {
  try {
    const { banned } = z.object({ banned: z.boolean() }).parse(req.body);
    if (req.params.id === req.user.id) throw new AppError(400, 'You cannot ban yourself');

    const target = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!target) throw new AppError(404, 'User not found');

    // You can only manage people below your own level
    if (RANK[target.role] >= RANK[req.user.role]) {
      throw new AppError(403, 'You cannot manage a user with an equal or higher role');
    }

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { isBanned: banned },
      select: safeFields,
    });
    audit(req, banned ? 'user.ban' : 'user.unban', { targetId: target.id, targetEmail: target.email, targetRole: target.role });
    res.json({ data: user });
  } catch (err) { next(err); }
});

// Only the super admin hands out roles
router.patch('/:id/role', requireRole('SUPER_ADMIN'), async (req, res, next) => {
  try {
    const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
    if (req.params.id === req.user.id) throw new AppError(400, 'You cannot change your own role');

    const target = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!target) throw new AppError(404, 'User not found');

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { role },
      select: safeFields,
    });
    audit(req, 'user.role', { targetId: target.id, targetEmail: target.email, from: target.role, to: role });
    res.json({ data: user });
  } catch (err) { next(err); }
});

module.exports = router;
