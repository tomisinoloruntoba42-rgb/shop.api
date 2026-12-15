require('dotenv').config();

const required = ['DATABASE_URL', 'JWT_SECRET', 'PAYSTACK_SECRET_KEY'];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required env var: ${key}`);
    process.exit(1);
  }
}

// Where the storefront runs. Used for CORS and for sending customers back after paying.
// Comma-separate several addresses if needed. The first one is used for return links.
const frontendOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
  .map((url) => url.trim().replace(/\/$/, ''))
  .filter(Boolean);

// How many requests one visitor may make. The defaults are fine for a real store;
// the automated tests raise them so they don't trip over each other.
const limit = (name, fallback) => Number(process.env[name]) || fallback;

// Behind a hosting company's proxy (like Render), every visitor appears to come from the proxy's address.
// Setting TRUST_PROXY=1 makes the app read the real visitor address instead, which the rate limits need.
module.exports = {
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
  rateLimits: {
    auth: limit('AUTH_RATE_LIMIT', 20),          // per 15 minutes, on /auth
    checkout: limit('CHECKOUT_RATE_LIMIT', 10),  // per minute, on /checkout
    upload: limit('UPLOAD_RATE_LIMIT', 30),      // per 15 minutes, on photo uploads
  },
  storeName: process.env.STORE_NAME || 'Shop',
  // Email. With no provider set, emails are printed in the terminal instead of being sent.
  email: {
    provider: (process.env.EMAIL_PROVIDER || '').trim().toLowerCase(), // 'resend' or 'brevo'
    apiKey: process.env.EMAIL_API_KEY,
    from: process.env.EMAIL_FROM, // the address emails come from
  },
  ownerEmail: process.env.OWNER_EMAIL, // optional: get an email for every new paid order
  // Optional: only needed for product photo uploads (cloudinary.com, free plan is enough)
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  },
  frontendOrigins,
  frontendUrl: frontendOrigins[0],
  port: process.env.PORT || 4000,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
  paystackSecretKey: process.env.PAYSTACK_SECRET_KEY,
  // Unpaid orders are cancelled and their stock released after this many minutes
  orderExpiryMinutes: 30,
};
