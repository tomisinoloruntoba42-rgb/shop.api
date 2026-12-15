const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('admin area', () => {
  let t, customer, support, admin, otherAdmin, superAdmin;
  before(async () => {
    t = await start({ env: { EMAIL_PROVIDER: 'brevo', EMAIL_API_KEY: 'k', EMAIL_FROM: 'shop@example.com' } });
    [customer, support, admin, otherAdmin, superAdmin] = await Promise.all(
      ['CUSTOMER', 'SUPPORT', 'ADMIN', 'ADMIN', 'SUPER_ADMIN'].map((r) => t.seed.user(r))
    );
  });
  after(() => t.close());

  const newOrder = async (status = 'PAID', qty = 2) => {
    const p = await t.seed.product({ price: 450000, stock: 10 });
    const o = await t.seed.order(customer, [{ product: p, quantity: qty }], { status });
    return { p, o };
  };
  const statusOf = async (o) => (await t.db.order.findUnique({ where: { id: o.id } })).status;
  const stockOf = async (p) => (await t.db.product.findUnique({ where: { id: p.id } })).stock;
  const mailTo = (email) => t.external.mail.filter((m) => m.body.to[0].email === email);

  describe('who can open what', () => {
    it('turns away logged-out visitors and customers everywhere', async () => {
      for (const path of ['/admin/orders', '/admin/users', '/admin/products', '/admin/audit']) {
        assert.equal((await t.call('GET', path)).status, 401, path);
        assert.equal((await t.call('GET', path, { as: customer })).status, 403, path);
      }
    });

    it('gives support staff orders only', async () => {
      assert.equal((await t.call('GET', '/admin/orders', { as: support })).status, 200);
      assert.equal((await t.call('GET', '/admin/users', { as: support })).status, 403);
      assert.equal((await t.call('GET', '/admin/products', { as: support })).status, 403);
      assert.equal((await t.call('GET', '/admin/audit', { as: support })).status, 403);
    });

    it('gives admins orders, users and products, but not the activity log', async () => {
      assert.equal((await t.call('GET', '/admin/orders', { as: admin })).status, 200);
      assert.equal((await t.call('GET', '/admin/users', { as: admin })).status, 200);
      assert.equal((await t.call('GET', '/admin/products', { as: admin })).status, 200);
      assert.equal((await t.call('GET', '/admin/audit', { as: admin })).status, 403);
    });

    it('gives the super admin everything', async () => {
      for (const path of ['/admin/orders', '/admin/users', '/admin/products', '/admin/audit']) {
        assert.equal((await t.call('GET', path, { as: superAdmin })).status, 200, path);
      }
    });
  });

  describe('orders', () => {
    it('lists orders with the customer and items, and filters by status', async () => {
      await newOrder('PAID');
      await newOrder('SHIPPED');
      const all = await t.call('GET', '/admin/orders', { as: support });
      assert.ok(all.body.data[0].user.email);
      assert.ok(all.body.data[0].items[0].product.name);
      assert.ok(!all.text.includes('passwordHash'));
      const shipped = await t.call('GET', '/admin/orders?status=SHIPPED', { as: support });
      assert.ok(shipped.body.data.every((o) => o.status === 'SHIPPED'));
      assert.equal((await t.call('GET', '/admin/orders?status=NONSENSE', { as: support })).status, 400);
    });

    it('moves an order forward one step at a time', async () => {
      const { o } = await newOrder('PAID');
      const step = (status) => t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status } });
      assert.equal((await step('SHIPPED')).status, 409, 'cannot skip preparing');
      assert.equal((await step('PROCESSING')).status, 200);
      assert.equal((await step('PROCESSING')).status, 409, 'cannot repeat a step');
      assert.equal((await step('SHIPPED')).status, 200);
      assert.equal((await step('DELIVERED')).status, 200);
      assert.equal((await step('PROCESSING')).status, 409, 'cannot go backwards');
      assert.equal(await statusOf(o), 'DELIVERED');
    });

    it('will not ship an unpaid order', async () => {
      const { o } = await newOrder('PENDING');
      assert.equal((await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'SHIPPED' } })).status, 409);
      assert.equal((await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'PROCESSING' } })).status, 409);
    });

    it('rejects statuses staff are not allowed to set', async () => {
      const { o } = await newOrder('PAID');
      for (const status of ['PAID', 'REFUNDED', 'CANCELLED', 'PENDING', 'FOO']) {
        assert.equal((await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: admin, body: { status } })).status, 400, status);
      }
    });

    it('emails the customer when an order ships and when it is delivered, but not when it is being prepared', async () => {
      const { o } = await newOrder('PAID');
      const base = mailTo(customer.email).length;
      await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'PROCESSING' } });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(mailTo(customer.email).length, base);
      await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'SHIPPED' } });
      assert.ok(await t.waitFor(() => mailTo(customer.email).length === base + 1));
      await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'DELIVERED' } });
      assert.ok(await t.waitFor(() => mailTo(customer.email).length === base + 2));
      assert.deepEqual(mailTo(customer.email).slice(base).map((m) => m.body.subject), ['Your order is on its way', 'Your order was delivered']);
    });

    it('returns 404 for an order that does not exist', async () => {
      assert.equal((await t.call('PATCH', '/admin/orders/nope/status', { as: support, body: { status: 'PROCESSING' } })).status, 404);
    });
  });

  describe('refunds', () => {
    it('lets support staff refund a paid order, puts unshipped stock back and emails the customer', async () => {
      const { p, o } = await newOrder('PAID', 2);
      const before = await stockOf(p);
      const mails = mailTo(customer.email).length;
      const r = await t.call('POST', `/admin/orders/${o.id}/refund`, { as: support, body: { reason: 'Changed mind' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { status: 'REFUNDED', restocked: true });
      assert.equal(await statusOf(o), 'REFUNDED');
      assert.equal(await stockOf(p), before + 2);
      const sent = t.external.paystack.refund.at(-1);
      assert.equal(sent.body.transaction, o.paymentRef);
      assert.equal(sent.body.merchant_note, 'Changed mind');
      assert.ok(await t.waitFor(() => mailTo(customer.email).length === mails + 1));
      assert.equal(mailTo(customer.email).at(-1).body.subject, 'Your refund is on its way');
    });

    it('does not restock an order that already shipped', async () => {
      const { p, o } = await newOrder('SHIPPED', 2);
      const before = await stockOf(p);
      const r = await t.call('POST', `/admin/orders/${o.id}/refund`, { as: admin, body: {} });
      assert.deepEqual(r.body, { status: 'REFUNDED', restocked: false });
      assert.equal(await stockOf(p), before);
    });

    it('puts the order back exactly as it was if Paystack refuses', async () => {
      const { p, o } = await newOrder('PROCESSING', 1);
      const before = await stockOf(p);
      t.external.paystack.failRefund = true;
      const r = await t.call('POST', `/admin/orders/${o.id}/refund`, { as: support, body: {} });
      t.external.paystack.failRefund = false;
      assert.equal(r.status, 502);
      assert.equal(await statusOf(o), 'PROCESSING');
      assert.equal(await stockOf(p), before);
    });

    it('refunds only once', async () => {
      const { o } = await newOrder('PAID');
      assert.equal((await t.call('POST', `/admin/orders/${o.id}/refund`, { as: admin, body: {} })).status, 200);
      const count = t.external.paystack.refund.length;
      assert.equal((await t.call('POST', `/admin/orders/${o.id}/refund`, { as: admin, body: {} })).status, 409);
      assert.equal(t.external.paystack.refund.length, count, 'no second refund was sent');
    });

    it('cannot refund an order that was never paid', async () => {
      const { o } = await newOrder('PENDING');
      assert.equal((await t.call('POST', `/admin/orders/${o.id}/refund`, { as: admin, body: {} })).status, 409);
      const cancelled = await newOrder('CANCELLED');
      assert.equal((await t.call('POST', `/admin/orders/${cancelled.o.id}/refund`, { as: admin, body: {} })).status, 409);
    });

    it('is not available to customers', async () => {
      const { o } = await newOrder('PAID');
      assert.equal((await t.call('POST', `/admin/orders/${o.id}/refund`, { as: customer, body: {} })).status, 403);
      assert.equal(await statusOf(o), 'PAID');
    });
  });

  describe('users', () => {
    it('lists users without their password hashes, with search and role filters', async () => {
      const r = await t.call('GET', '/admin/users', { as: admin });
      assert.ok(!r.text.includes('passwordHash'));
      const found = await t.call('GET', `/admin/users?q=${encodeURIComponent(customer.email)}`, { as: admin });
      assert.deepEqual(found.body.data.map((u) => u.id), [customer.id]);
      const supports = await t.call('GET', '/admin/users?role=SUPPORT', { as: admin });
      assert.ok(supports.body.data.every((u) => u.role === 'SUPPORT'));
    });

    it('lets an admin ban and unban a customer, and the ban works at once', async () => {
      const victim = await t.seed.user();
      const token = t.tokenFor(victim);
      assert.equal((await t.call('PATCH', `/admin/users/${victim.id}/ban`, { as: admin, body: { banned: true } })).status, 200);
      assert.equal((await t.call('GET', '/auth/me', { token })).status, 401);
      assert.equal((await t.call('PATCH', `/admin/users/${victim.id}/ban`, { as: admin, body: { banned: false } })).status, 200);
      assert.equal((await t.call('GET', '/auth/me', { token })).status, 200);
    });

    it('stops anyone banning themselves, an equal, or someone above them', async () => {
      assert.equal((await t.call('PATCH', `/admin/users/${admin.id}/ban`, { as: admin, body: { banned: true } })).status, 400);
      assert.equal((await t.call('PATCH', `/admin/users/${otherAdmin.id}/ban`, { as: admin, body: { banned: true } })).status, 403);
      assert.equal((await t.call('PATCH', `/admin/users/${superAdmin.id}/ban`, { as: admin, body: { banned: true } })).status, 403);
      assert.equal((await t.call('PATCH', `/admin/users/${superAdmin.id}/ban`, { as: superAdmin, body: { banned: true } })).status, 400);
      assert.equal((await t.call('PATCH', `/admin/users/${support.id}/ban`, { as: support, body: { banned: true } })).status, 403);
    });

    it('lets the super admin ban an admin', async () => {
      const lowly = await t.seed.user('ADMIN');
      assert.equal((await t.call('PATCH', `/admin/users/${lowly.id}/ban`, { as: superAdmin, body: { banned: true } })).status, 200);
    });

    it('lets only the super admin change roles, and never their own', async () => {
      const target = await t.seed.user();
      assert.equal((await t.call('PATCH', `/admin/users/${target.id}/role`, { as: admin, body: { role: 'SUPPORT' } })).status, 403);
      assert.equal((await t.call('PATCH', `/admin/users/${target.id}/role`, { as: support, body: { role: 'ADMIN' } })).status, 403);
      assert.equal((await t.call('PATCH', `/admin/users/${target.id}/role`, { as: superAdmin, body: { role: 'SUPPORT' } })).status, 200);
      assert.equal((await t.db.user.findUnique({ where: { id: target.id } })).role, 'SUPPORT');
      assert.equal((await t.call('PATCH', `/admin/users/${superAdmin.id}/role`, { as: superAdmin, body: { role: 'CUSTOMER' } })).status, 400);
      assert.equal((await t.call('PATCH', `/admin/users/${target.id}/role`, { as: superAdmin, body: { role: 'GOD' } })).status, 400);
    });

    it('applies a role change straight away', async () => {
      const target = await t.seed.user('CUSTOMER');
      assert.equal((await t.call('GET', '/admin/orders', { as: target })).status, 403);
      await t.call('PATCH', `/admin/users/${target.id}/role`, { as: superAdmin, body: { role: 'SUPPORT' } });
      assert.equal((await t.call('GET', '/admin/orders', { token: t.tokenFor(target) })).status, 200);
    });

    it('returns 404 for a user that does not exist', async () => {
      assert.equal((await t.call('PATCH', '/admin/users/nope/ban', { as: admin, body: { banned: true } })).status, 404);
    });
  });

  describe('hidden products', () => {
    it('shows hidden products to admins, with a single-product route', async () => {
      const hidden = await t.seed.product({ name: 'Backroom item', isActive: false });
      const list = await t.call('GET', '/admin/products?active=false', { as: admin });
      assert.ok(list.body.data.some((p) => p.id === hidden.id));
      assert.ok(list.body.data.every((p) => p.isActive === false));
      assert.equal((await t.call('GET', `/admin/products/${hidden.id}`, { as: admin })).status, 200);
      assert.equal((await t.call('GET', '/admin/products/nope', { as: admin })).status, 404);
      assert.equal((await t.call('GET', `/admin/products/${hidden.id}`, { as: support })).status, 403);
    });
  });
});
