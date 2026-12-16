const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

// Every route in the app, and the lowest role allowed to use it.
// If someone adds or loosens a route by mistake, this table is what catches it.
const ROUTES = [
  // [method, path, who may use it]
  ['GET', '/health', 'anyone'],
  ['GET', '/products', 'anyone'],
  ['GET', '/products/x', 'anyone'],
  ['GET', '/products/x/reviews', 'anyone'],
  ['GET', '/categories', 'anyone'],
  ['POST', '/auth/login', 'anyone'],
  ['POST', '/auth/register', 'anyone'],
  ['POST', '/auth/forgot-password', 'anyone'],
  ['POST', '/auth/reset-password', 'anyone'],

  ['GET', '/auth/me', 'CUSTOMER'],
  ['GET', '/addresses', 'CUSTOMER'],
  ['POST', '/addresses', 'CUSTOMER'],
  ['PUT', '/addresses/x', 'CUSTOMER'],
  ['POST', '/addresses/x/default', 'CUSTOMER'],
  ['DELETE', '/addresses/x', 'CUSTOMER'],
  ['POST', '/checkout', 'CUSTOMER'],
  ['GET', '/orders/my-orders', 'CUSTOMER'],
  ['GET', '/orders/x', 'CUSTOMER'],
  ['POST', '/orders/x/cancel', 'CUSTOMER'],
  ['POST', '/orders/x/verify-payment', 'CUSTOMER'],
  ['POST', '/products/x/reviews', 'CUSTOMER'],
  ['PUT', '/reviews/x', 'CUSTOMER'],
  ['DELETE', '/reviews/x', 'CUSTOMER'],

  ['GET', '/admin/orders', 'SUPPORT'],
  ['GET', '/admin/orders/x', 'SUPPORT'],
  ['PATCH', '/admin/orders/x/status', 'SUPPORT'],
  ['POST', '/admin/orders/x/refund', 'SUPPORT'],

  ['POST', '/products', 'ADMIN'],
  ['PUT', '/products/x', 'ADMIN'],
  ['DELETE', '/products/x', 'ADMIN'],
  ['POST', '/categories', 'ADMIN'],
  ['PUT', '/categories/x', 'ADMIN'],
  ['DELETE', '/categories/x', 'ADMIN'],
  ['GET', '/admin/products', 'ADMIN'],
  ['GET', '/admin/products/x', 'ADMIN'],
  ['GET', '/admin/users', 'ADMIN'],
  ['PATCH', '/admin/users/x/ban', 'ADMIN'],
  ['POST', '/admin/uploads/image', 'ADMIN'],

  ['PATCH', '/admin/users/x/role', 'SUPER_ADMIN'],
  ['GET', '/admin/audit', 'SUPER_ADMIN'],
];

const LEVEL = { anyone: 0, CUSTOMER: 1, SUPPORT: 2, ADMIN: 3, SUPER_ADMIN: 4 };

let t;
const people = {};
before(async () => {
  t = await start();
  for (const role of ['CUSTOMER', 'SUPPORT', 'ADMIN', 'SUPER_ADMIN']) people[role] = await t.seed.user(role);
});
after(() => t.close());

describe('who can reach what', () => {
  for (const [method, path, needs] of ROUTES) {
    it(`${method} ${path} needs ${needs === 'anyone' ? 'no login' : needs.toLowerCase().replace('_', ' ')}`, async () => {
      const visitors = [['visitor', null, 0], ['CUSTOMER', people.CUSTOMER, 1], ['SUPPORT', people.SUPPORT, 2], ['ADMIN', people.ADMIN, 3], ['SUPER_ADMIN', people.SUPER_ADMIN, 4]];
      for (const [label, user, level] of visitors) {
        const r = await t.call(method, path, { as: user ?? undefined, body: method === 'GET' || method === 'DELETE' ? undefined : {} });
        const allowed = level >= LEVEL[needs];
        if (allowed) {
          assert.ok(![401, 403].includes(r.status), `${label} should be let in but got ${r.status}`);
        } else {
          assert.equal(r.status, label === 'visitor' ? 401 : 403, `${label} should be turned away`);
        }
      }
    });
  }

  it('the table covers every route the app has', () => {
    const app = require('../src/app');
    const canonical = (route) => route
      .replace(/\(\?:\/\(\[\^\/\]\+\?\)\)/g, '/:p') // mounted params like /products/:productId/reviews
      .replace(/\/:[A-Za-z]+/g, '/:p')                     // route params like /:id
      .replace(/\/x(?=\/|$)/g, '/:p')                     // the "x" placeholders in the table above
      .replace(/\/+$/, '') || '/';

    const found = new Set();
    const walk = (stack, prefix) => {
      for (const layer of stack) {
        if (layer.route) {
          for (const m of Object.keys(layer.route.methods)) found.add(`${m.toUpperCase()} ${canonical(prefix + layer.route.path)}`);
        } else if (layer.name === 'router' && layer.handle.stack) {
          const mount = layer.regexp.source.replace('\\/?(?=\\/|$)', '').replace(/^\^/, '').replace(/\\\//g, '/');
          walk(layer.handle.stack, prefix + mount);
        }
      }
    };
    walk(app._router.stack, '');

    const listed = new Set(ROUTES.map(([m, p]) => `${m} ${canonical(p)}`));
    const missing = [...found].filter((r) => !r.startsWith('POST /webhooks') && !listed.has(r));
    assert.deepEqual(missing, [], `routes missing from the access table: ${missing.join(', ')}`);
    const stale = [...listed].filter((r) => !found.has(r));
    assert.deepEqual(stale, [], `table lists routes that no longer exist: ${stale.join(', ')}`);
  });
});

describe('general protections', () => {
  let customer;
  before(async () => { customer = await t.seed.user(); });

  it('only lets the storefront talk to the API from a browser', async () => {
    const good = await t.call('GET', '/products', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(good.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const bad = await t.call('GET', '/products', { headers: { Origin: 'https://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
  });

  it('sends the standard security headers and hides what it is built with', async () => {
    const r = await t.call('GET', '/health');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(r.headers.get('strict-transport-security'));
    assert.equal(r.headers.get('x-powered-by'), null);
  });

  it('refuses oversized JSON bodies', async () => {
    const r = await t.call('POST', '/auth/login', { body: { email: 'a@b.co', password: 'x'.repeat(200 * 1024) } });
    assert.equal(r.status, 413);
  });

  it('answers unknown routes with a plain 404', async () => {
    const r = await t.call('GET', '/nothing/here');
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: 'Route not found' });
  });

  it('does not leak internals when something unexpected breaks', async () => {
    const original = t.db.product.findMany;
    t.db.product.findMany = async () => { throw new Error('secret table name: users_v2 at /srv/app/db.js:42'); };
    const r = await t.call('GET', '/products');
    t.db.product.findMany = original;
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: 'Something went wrong' });
    assert.ok(!r.text.includes('users_v2') && !r.text.includes('/srv/app'));
  });

  it('rejects malformed login headers', async () => {
    for (const header of ['Bearer', 'Bearer ', 'Basic abc123', 'bearer', 'Token xyz']) {
      const r = await t.call('GET', '/auth/me', { headers: { Authorization: header } });
      assert.equal(r.status, 401, header);
    }
  });

  it('treats odd search text as plain text', async () => {
    for (const q of ["'; DROP TABLE products; --", '<script>alert(1)</script>', '%00', '../../etc/passwd', '{"$ne":null}']) {
      const r = await t.call('GET', `/products?q=${encodeURIComponent(q)}`);
      assert.equal(r.status, 200, q);
      assert.equal(r.body.total, 0);
    }
  });

  it("does not expose other people's data through guessable ids", async () => {
    const other = await t.seed.user();
    const p = await t.seed.product();
    const order = await t.seed.order(other, [{ product: p, quantity: 1 }]);
    const r = await t.call('GET', `/orders/${order.id}`, { as: customer });
    assert.equal(r.status, 404);
    assert.ok(!r.text.includes(other.email));
  });
});
