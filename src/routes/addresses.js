const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../db');
const { verifyToken } = require('../middleware/auth');
const { AppError } = require('../errors');
const { shippingSchema } = require('../schemas');

const MAX_ADDRESSES = 10;

const createSchema = shippingSchema.extend({ isDefault: z.boolean().optional() });
const updateSchema = shippingSchema.partial();

router.use(verifyToken);

// Every query below filters by userId, so nobody can see or touch another person's addresses
async function loadOwnAddress(req) {
  const address = await prisma.address.findFirst({ where: { id: req.params.id, userId: req.user.id } });
  if (!address) throw new AppError(404, 'Address not found');
  return address;
}

router.get('/', async (req, res, next) => {
  try {
    const data = await prisma.address.findMany({
      where: { userId: req.user.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    res.json({ data });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const { isDefault, ...fields } = createSchema.parse(req.body);
    const count = await prisma.address.count({ where: { userId: req.user.id } });
    if (count >= MAX_ADDRESSES) throw new AppError(400, `You can save up to ${MAX_ADDRESSES} addresses`);

    const makeDefault = isDefault === true || count === 0; // the first address is always the default
    const address = await prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.address.updateMany({ where: { userId: req.user.id }, data: { isDefault: false } });
      }
      return tx.address.create({ data: { ...fields, userId: req.user.id, isDefault: makeDefault } });
    });
    res.status(201).json({ data: address });
  } catch (err) { next(err); }
});

router.put('/:id', async (req, res, next) => {
  try {
    const data = updateSchema.parse(req.body);
    if (Object.keys(data).length === 0) throw new AppError(400, 'Nothing to update');
    const address = await loadOwnAddress(req);
    const updated = await prisma.address.update({ where: { id: address.id }, data });
    res.json({ data: updated });
  } catch (err) { next(err); }
});

router.post('/:id/default', async (req, res, next) => {
  try {
    const address = await loadOwnAddress(req);
    const updated = await prisma.$transaction(async (tx) => {
      await tx.address.updateMany({ where: { userId: req.user.id }, data: { isDefault: false } });
      return tx.address.update({ where: { id: address.id }, data: { isDefault: true } });
    });
    res.json({ data: updated });
  } catch (err) { next(err); }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const address = await loadOwnAddress(req);
    await prisma.$transaction(async (tx) => {
      await tx.address.delete({ where: { id: address.id } });
      if (address.isDefault) {
        // Promote the newest remaining address so there is still a default
        const next = await tx.address.findFirst({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' } });
        if (next) await tx.address.update({ where: { id: next.id }, data: { isDefault: true } });
      }
    });
    res.status(204).end();
  } catch (err) { next(err); }
});

module.exports = router;
