const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { notFound, errorHandler } = require('./middleware/error');
const { frontendOrigins, rateLimits, trustProxy } = require('./config');

const app = express();
app.set('trust proxy', trustProxy);

app.use(helmet());
app.use(cors({ origin: frontendOrigins }));

// Webhooks MUST be mounted before express.json(): they need the raw body to verify the signature.
app.use('/webhooks', require('./routes/webhooks'));

app.use(express.json({ limit: '100kb' }));

const limiter = (limit, windowMs, message) =>
  rateLimit({ windowMs, limit, standardHeaders: true, legacyHeaders: false, message: { error: message } });

const authLimiter = limiter(rateLimits.auth, 15 * 60 * 1000, 'Too many attempts, try again later');
const uploadLimiter = limiter(rateLimits.upload, 15 * 60 * 1000, 'Too many uploads, try again later');
const checkoutLimiter = limiter(rateLimits.checkout, 60 * 1000, 'Too many checkout attempts, slow down');

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.use('/auth', authLimiter, require('./routes/auth'));
app.use('/categories', require('./routes/categories'));
const { productReviews, reviewRoutes } = require('./routes/reviews');
app.use('/products/:productId/reviews', productReviews);
app.use('/products', require('./routes/products'));
app.use('/reviews', reviewRoutes);
app.use('/addresses', require('./routes/addresses'));
app.use('/checkout', checkoutLimiter, require('./routes/checkout'));
app.use('/orders', require('./routes/orders'));
app.use('/admin/uploads', uploadLimiter);
app.use('/admin', require('./routes/admin'));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
