const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { z } = require('zod');
const prisma = require('../db');
const { jwtSecret, jwtExpiresIn, frontendUrl } = require('../config');
const { verifyToken } = require('../middleware/auth');
const { sendEmail } = require('../mailer');
const templates = require('../emails/templates');

const registerSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(100),
});

const loginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(1),
});

const forgotPasswordSchema = z.object({
  email: z.string().email().toLowerCase(),
});

const resetPasswordSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/i),
  password: z.string().min(8).max(100),
});

const signToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, jwtSecret, { expiresIn: jwtExpiresIn });

const publicUser = ({ id, name, email, role }) => ({ id, name, email, role });
const hashResetToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Role is NEVER read from the request body: everyone registers as CUSTOMER.
router.post('/register', async (req, res, next) => {
  try {
    const { name, email, password } = registerSchema.parse(req.body);
    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) return res.status(409).json({ error: 'Email already registered' });

    const user = await prisma.user.create({
      data: { name, email, passwordHash: await bcrypt.hash(password, 12) },
    });
    res.status(201).json({ user: publicUser(user), token: signToken(user) });
  } catch (err) { next(err); }
});

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    const ok = user && !user.isBanned && (await bcrypt.compare(password, user.passwordHash));
    if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
    res.json({ user: publicUser(user), token: signToken(user) });
  } catch (err) { next(err); }
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    const { email } = forgotPasswordSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });

    if (user && !user.isBanned) {
      const token = crypto.randomBytes(32).toString('hex');
      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordResetTokenHash: hashResetToken(token),
          passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
        },
      });

      const url = `${frontendUrl}/reset-password?token=${encodeURIComponent(token)}`;
      await sendEmail({ to: user.email, ...templates.passwordReset({ name: user.name, url }) });
    }

    res.json({ message: 'If an account exists for that email, a password reset link has been sent.' });
  } catch (err) { next(err); }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const { token, password } = resetPasswordSchema.parse(req.body);
    const tokenHash = hashResetToken(token);
    const user = await prisma.user.findUnique({ where: { passwordResetTokenHash: tokenHash } });

    if (!user || !user.passwordResetExpires || user.passwordResetExpires <= new Date()) {
      return res.status(400).json({ error: 'Invalid or expired reset token' });
    }

    const result = await prisma.user.updateMany({
      where: {
        id: user.id,
        passwordResetTokenHash: tokenHash,
        passwordResetExpires: { gt: new Date() },
      },
      data: {
        passwordHash: await bcrypt.hash(password, 12),
        passwordResetTokenHash: null,
        passwordResetExpires: null,
      },
    });

    if (result.count !== 1) return res.status(400).json({ error: 'Invalid or expired reset token' });
    res.json({ message: 'Password has been reset. You can now log in.' });
  } catch (err) { next(err); }
});

router.get('/me', verifyToken, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    res.json({ user: publicUser(user) });
  } catch (err) { next(err); }
});

module.exports = router;
