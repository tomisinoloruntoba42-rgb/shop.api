const router = require('express').Router();
const { verifyToken, requireRole } = require('../../middleware/auth');

// Everything under /admin needs a login, then a role check per area.
router.use(verifyToken);
router.use('/orders', requireRole('SUPPORT', 'ADMIN', 'SUPER_ADMIN'), require('./orders'));
router.use('/users', requireRole('ADMIN', 'SUPER_ADMIN'), require('./users'));
router.use('/audit', requireRole('SUPER_ADMIN'), require('./audit'));
router.use('/uploads', requireRole('ADMIN', 'SUPER_ADMIN'), require('./uploads'));
router.use('/products', requireRole('ADMIN', 'SUPER_ADMIN'), require('./products'));

module.exports = router;
