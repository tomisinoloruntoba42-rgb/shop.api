const jwt = require('jsonwebtoken');
const prisma = require('../db');
const { jwtSecret } = require('../config');

// Requires a valid JWT. Re-checks the DB so bans and role changes apply immediately.
async function verifyToken(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const payload = jwt.verify(token, jwtSecret);
    const user = await prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.isBanned) return res.status(401).json({ error: 'Unauthorized' });
    req.user = { id: user.id, role: user.role, email: user.email, name: user.name };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Usage: requireRole('ADMIN', 'SUPER_ADMIN')
const requireRole = (...allowed) => (req, res, next) =>
  allowed.includes(req.user?.role)
    ? next()
    : res.status(403).json({ error: 'Forbidden' });

module.exports = { verifyToken, requireRole };
