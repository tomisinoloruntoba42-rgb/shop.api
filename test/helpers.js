// Shared setup for the tests: starts the real app against a fake database,
// and fakes Paystack, Cloudinary and the email provider so nothing leaves your computer.
const http = require('http');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createFakeDb } = require('./fakeDb');

const realFetch = global.fetch;

function reply(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const parseBody = (body) => {
  if (typeof body === 'string') { try { return JSON.parse(body); } catch { return body; } }
  if (body && typeof body.entries === 'function') return Object.fromEntries(body.entries()); // FormData
  return body;
};

let started = false;

async function start({ env = {} } = {}) {
  if (started) throw new Error('start() can only be called once per test file. Put all the suites in the file under one shared setup.');
  started = true;
  Object.assign(process.env, {
    PAYSTACK_SECRET_KEY: 'sk_test_secret',
    DATABASE_URL: 'postgresql://fake',
    JWT_SECRET: 'test-jwt-secret',
    STORE_NAME: 'Test Shop',
    AUTH_RATE_LIMIT: '100000',
    CHECKOUT_RATE_LIMIT: '100000',
    UPLOAD_RATE_LIMIT: '100000',
    ...env,
  });

  // What the outside services will answer. Tests change these to simulate problems.
  const external = {
    paystack: { init: [], verify: [], refund: [], failInit: false, failRefund: false, verifyData: {} },
    mail: [],
    mailStatus: 200,
    cloudinary: [],
    cloudinaryStatus: 200,
  };

  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('http://localhost') || u.startsWith('http://127.0.0.1')) return realFetch(url, opts);

    const record = { url: u, method: opts.method, headers: opts.headers, body: parseBody(opts.body) };

    if (u === 'https://api.paystack.co/transaction/initialize') {
      external.paystack.init.push(record);
      if (external.paystack.failInit) return reply(400, { status: false, message: 'Invalid key' });
      return reply(200, { status: true, data: { authorization_url: `https://checkout.paystack.test/${record.body.reference}`, reference: record.body.reference } });
    }
    if (u.startsWith('https://api.paystack.co/transaction/verify/')) {
      const reference = decodeURIComponent(u.split('/').pop());
      external.paystack.verify.push({ ...record, reference });
      return reply(200, { status: true, data: external.paystack.verifyData[reference] ?? { status: 'abandoned', amount: 0, currency: 'NGN' } });
    }
    if (u === 'https://api.paystack.co/refund') {
      external.paystack.refund.push(record);
      if (external.paystack.failRefund) return reply(400, { status: false, message: 'Refund not allowed' });
      return reply(200, { status: true, data: { status: 'pending' } });
    }
    if (u === 'https://api.brevo.com/v3/smtp/email' || u === 'https://api.resend.com/emails') {
      if (external.mailStatus !== 200) { external.mail.push({ ...record, failed: true }); return reply(external.mailStatus, 'provider error'); }
      external.mail.push(record);
      return reply(200, {});
    }
    if (u.startsWith('https://api.cloudinary.com/')) {
      external.cloudinary.push(record);
      if (external.cloudinaryStatus !== 200) return reply(external.cloudinaryStatus, { error: { message: 'bad' } });
      return reply(200, { secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/shop/products/test.png' });
    }
    throw new Error(`Test tried to reach the real internet: ${u}`);
  };

  // Keep test output clean. Set DEBUG_TESTS=1 to see everything the app prints.
  const logs = [];
  for (const level of ['log', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => { logs.push(args.map(String).join(' ')); if (process.env.DEBUG_TESTS) original(...args); };
  }

  const db = createFakeDb();
  const dbPath = require.resolve(path.join(__dirname, '../src/db'));
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
  const app = require('../src/app');
  const server = await new Promise((resolve) => { const s = http.createServer(app).listen(0, () => resolve(s)); });
  const base = `http://localhost:${server.address().port}`;

  const tokenFor = (user, opts = {}) =>
    jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: opts.expiresIn ?? '1h' });

  async function call(method, route, { as, token, body, headers = {}, raw } = {}) {
    const h = { ...headers };
    if (as) h.Authorization = `Bearer ${tokenFor(as)}`;
    if (token) h.Authorization = `Bearer ${token}`;
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; payload = JSON.stringify(body); }
    const res = await realFetch(base + route, { method, headers: h, body: payload });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  let counter = 0;
  const passwordHash = bcrypt.hashSync('password123', 4);

  const seed = {
    user: (role = 'CUSTOMER', over = {}) => {
      counter += 1;
      return db.user.create({ data: { name: `${role} Person ${counter}`, email: `${role.toLowerCase()}${counter}@test.com`, passwordHash, role, ...over } });
    },
    category: (over = {}) => { counter += 1; return db.category.create({ data: { name: `Category ${counter}`, ...over } }); },
    product: (over = {}) => {
      counter += 1;
      return db.product.create({ data: { name: `Product ${counter}`, description: 'A product', price: 100000, stock: 10, ...over } });
    },
    address: (user, over = {}) => db.address.create({ data: { userId: user.id, fullName: user.name, phone: '08012345678', address: '12 Test Street', city: 'Abuja', state: 'FCT', ...over } }),
    // lines: [{ product, quantity }]
    order: async (user, lines, over = {}) => {
      counter += 1;
      const items = lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, unitPrice: l.product.price }));
      const total = items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);
      return db.order.create({
        data: {
          userId: user.id, total, paymentRef: `ref-${counter}`, status: 'PENDING',
          shippingInfo: { fullName: user.name, phone: '08012345678', address: '12 Test Street', city: 'Abuja', state: 'FCT' },
          items: { create: items }, ...over,
        },
      });
    },
  };

  async function waitFor(check, ms = 3000) {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (await check()) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  }

  return { call, seed, db, external, logs, tokenFor, waitFor, base, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { start };
