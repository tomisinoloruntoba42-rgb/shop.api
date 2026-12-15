const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../db');
const { verifyToken, requireRole } = require('../middleware/auth');
const { audit } = require('../audit');

const adminOnly = [verifyToken, requireRole('ADMIN', 'SUPER_ADMIN')];
const categorySchema = z.object({ name: z.string().trim().min(2).max(60) });

// Public
router.get('/', async (req, res, next) => {
  try {
    const categories = await prisma.category.findMany({ orderBy: { name: 'asc' } });
    res.json({ data: categories });
  } catch (err) { next(err); }
});

// Admin only
router.post('/', adminOnly, async (req, res, next) => {
  try {
    const data = categorySchema.parse(req.body);
    const category = await prisma.category.create({ data });
    audit(req, 'category.create', { categoryId: category.id, name: category.name });
    res.status(201).json({ data: category });
  } catch (err) { next(err); }
});

router.put('/:id', adminOnly, async (req, res, next) => {
  try {
    const data = categorySchema.parse(req.body);
    const category = await prisma.category.update({ where: { id: req.params.id }, data });
    audit(req, 'category.rename', { categoryId: category.id, name: category.name });
    res.json({ data: category });
  } catch (err) { next(err); }
});

// Products in the deleted category are kept, they just become uncategorised
router.delete('/:id', adminOnly, async (req, res, next) => {
  try {
    const category = await prisma.category.delete({ where: { id: req.params.id } });
    audit(req, 'category.delete', { categoryId: category.id, name: category.name });
    res.status(204).end();
  } catch (err) { next(err); }
});

module.exports = router;
