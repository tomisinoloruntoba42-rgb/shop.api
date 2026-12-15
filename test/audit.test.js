const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('audit log', () => {
  let t, customer, support, admin, superAdmin;
  before(async () => {
    t = await start();
    [customer, support, admin, superAdmin] = await Promise.all(['CUSTOMER', 'SUPPORT', 'ADMIN', 'SUPER_ADMIN'].map((r) => t.seed.user(r)));
  });
  after(() => t.close());

  const entries = () => t.db.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
  const last = async () => (await entries()).at(-1);
  const logged = (action) => t.waitFor(async () => (await entries()).some((e) => e.action === action));
  const find = async (action) => (await entries()).filter((e) => e.action === action).at(-1);

  it('records who did a refund, with the amount', async () => {
    const p = await t.seed.product({ price: 450000 });
    const o = await t.seed.order(customer, [{ product: p, quantity: 2 }], { status: 'PAID' });
    await t.call('POST', `/admin/orders/${o.id}/refund`, { as: support, body: { reason: 'Damaged' } });
    assert.ok(await logged('order.refund'));
    const e = await find('order.refund');
    assert.equal(e.actorId, support.id);
    assert.equal(e.actorEmail, support.email);
    assert.equal(e.actorRole, 'SUPPORT');
    assert.equal(e.details.orderId, o.id);
    assert.equal(e.details.amount, 900000);
    assert.equal(e.details.reason, 'Damaged');
  });

  it('records order status changes with the before and after', async () => {
    const p = await t.seed.product();
    const o = await t.seed.order(customer, [{ product: p, quantity: 1 }], { status: 'PAID' });
    await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'PROCESSING' } });
    assert.ok(await logged('order.status'));
    const e = await find('order.status');
    assert.deepEqual([e.details.from, e.details.to], ['PAID', 'PROCESSING']);
  });

  it('does not record attempts that failed', async () => {
    const before = (await entries()).length;
    const p = await t.seed.product();
    const o = await t.seed.order(customer, [{ product: p, quantity: 1 }], { status: 'PAID' });
    await t.call('PATCH', `/admin/orders/${o.id}/status`, { as: support, body: { status: 'DELIVERED' } }); // not allowed
    await t.call('POST', `/admin/orders/${o.id}/refund`, { as: customer, body: {} }); // not allowed
    await new Promise((r) => setTimeout(r, 80));
    assert.equal((await entries()).length, before);
  });

  it('records bans and role changes', async () => {
    const target = await t.seed.user();
    await t.call('PATCH', `/admin/users/${target.id}/ban`, { as: admin, body: { banned: true } });
    await t.call('PATCH', `/admin/users/${target.id}/role`, { as: superAdmin, body: { role: 'SUPPORT' } });
    assert.ok(await logged('user.ban'));
    assert.ok(await logged('user.role'));
    const role = await find('user.role');
    assert.deepEqual([role.details.from, role.details.to, role.details.targetId, role.details.targetEmail], ['CUSTOMER', 'SUPPORT', target.id, target.email]);
    assert.equal(role.actorRole, 'SUPER_ADMIN');
  });

  it('records price changes with the old and new price', async () => {
    const p = await t.seed.product({ name: 'Lamp', price: 100000, stock: 5 });
    await t.call('PUT', `/products/${p.id}`, { as: admin, body: { price: 150000, stock: 5 } });
    assert.ok(await logged('product.update'));
    const e = await find('product.update');
    assert.deepEqual(e.details.changes, { price: [100000, 150000] });
    assert.equal(e.actorEmail, admin.email);
  });

  it('records hiding and restoring a product', async () => {
    const p = await t.seed.product({ name: 'Toggle' });
    await t.call('PUT', `/products/${p.id}`, { as: admin, body: { isActive: false } });
    assert.ok(await logged('product.hide'));
    await t.call('PUT', `/products/${p.id}`, { as: admin, body: { isActive: true } });
    assert.ok(await logged('product.restore'));
    await t.call('DELETE', `/products/${p.id}`, { as: admin });
    assert.equal((await entries()).filter((e) => e.action === 'product.hide').length, 2);
  });

  it('records new products and category changes', async () => {
    await t.call('POST', '/products', { as: admin, body: { name: 'Fresh', description: 'New', price: 500000, stock: 3 } });
    assert.ok(await logged('product.create'));
    const c = await t.call('POST', '/categories', { as: admin, body: { name: 'Garden' } });
    await t.call('PUT', `/categories/${c.body.data.id}`, { as: admin, body: { name: 'Outdoors' } });
    await t.call('DELETE', `/categories/${c.body.data.id}`, { as: admin });
    for (const action of ['category.create', 'category.rename', 'category.delete']) assert.ok(await logged(action), action);
  });

  it("records an admin removing someone else's review, but not people deleting their own", async () => {
    const p = await t.seed.product();
    await t.seed.order(customer, [{ product: p, quantity: 1 }], { status: 'PAID' });
    const mine = await t.call('POST', `/products/${p.id}/reviews`, { as: customer, body: { rating: 5 } });
    const count = (await entries()).filter((e) => e.action === 'review.delete').length;
    await t.call('DELETE', `/reviews/${mine.body.data.id}`, { as: customer });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal((await entries()).filter((e) => e.action === 'review.delete').length, count);

    const again = await t.call('POST', `/products/${p.id}/reviews`, { as: customer, body: { rating: 1, comment: 'Rude words' } });
    await t.call('DELETE', `/reviews/${again.body.data.id}`, { as: admin });
    assert.ok(await t.waitFor(async () => (await entries()).filter((e) => e.action === 'review.delete').length === count + 1));
  });

  it('never stores passwords, tokens or keys', async () => {
    const dump = JSON.stringify(await entries());
    for (const secret of ['passwordHash', 'sk_test_secret', 'test-jwt-secret', 'password123', 'Bearer ']) {
      assert.ok(!dump.includes(secret), `found ${secret}`);
    }
  });

  it('still prints a line in the terminal', async () => {
    assert.ok(t.logs.some((l) => l.startsWith('[AUDIT]') && l.includes('order.refund')));
  });

  it('does not block the action if the log cannot be saved', async () => {
    const original = t.db.auditLog.create;
    t.db.auditLog.create = async () => { throw new Error('database is down'); };
    const target = await t.seed.user();
    const r = await t.call('PATCH', `/admin/users/${target.id}/ban`, { as: admin, body: { banned: true } });
    t.db.auditLog.create = original;
    assert.equal(r.status, 200);
    assert.ok(await t.waitFor(() => t.logs.some((l) => l.includes('Audit log could not be saved'))));
  });

  it('does not block the action if the audit table does not exist yet', async () => {
    // This is what happens when the database update was not run: the Prisma client has no AuditLog model
    const original = t.db.auditLog;
    t.db.auditLog = undefined;
    const target = await t.seed.user();
    const r = await t.call('PATCH', `/admin/users/${target.id}/ban`, { as: admin, body: { banned: true } });
    t.db.auditLog = original;
    assert.equal(r.status, 200);
    assert.equal((await t.db.user.findUnique({ where: { id: target.id } })).isBanned, true);
    assert.ok(t.logs.some((l) => l.includes('Audit log could not be saved') && l.includes('npx prisma db push')));
  });

  describe('reading the log', () => {
    it('is for the super admin only', async () => {
      assert.equal((await t.call('GET', '/admin/audit')).status, 401);
      assert.equal((await t.call('GET', '/admin/audit', { as: customer })).status, 403);
      assert.equal((await t.call('GET', '/admin/audit', { as: support })).status, 403);
      assert.equal((await t.call('GET', '/admin/audit', { as: admin })).status, 403);
      assert.equal((await t.call('GET', '/admin/audit', { as: superAdmin })).status, 200);
    });

    it('shows the newest entries first, and can filter and page', async () => {
      const all = await t.call('GET', '/admin/audit?limit=100', { as: superAdmin });
      const times = all.body.data.map((e) => new Date(e.createdAt).getTime());
      assert.deepEqual(times, [...times].sort((a, b) => b - a));

      const refunds = await t.call('GET', '/admin/audit?action=order.refund', { as: superAdmin });
      assert.ok(refunds.body.data.length >= 1 && refunds.body.data.every((e) => e.action === 'order.refund'));

      const mine = await t.call('GET', `/admin/audit?actorId=${support.id}`, { as: superAdmin });
      assert.ok(mine.body.data.every((e) => e.actorId === support.id));

      const page = await t.call('GET', '/admin/audit?limit=2&page=2', { as: superAdmin });
      assert.equal(page.body.data.length, 2);
      assert.equal((await t.call('GET', '/admin/audit?limit=1000', { as: superAdmin })).status, 400);
    });

    it('is read-only: there is no way to edit or delete entries', async () => {
      const entry = await last();
      for (const method of ['PUT', 'PATCH', 'DELETE', 'POST']) {
        const r = await t.call(method, `/admin/audit/${entry.id}`, { as: superAdmin, body: {} });
        assert.equal(r.status, method === 'POST' ? 404 : 404);
      }
      assert.equal((await t.call('DELETE', '/admin/audit', { as: superAdmin })).status, 404);
      assert.ok(await t.db.auditLog.findUnique({ where: { id: entry.id } }));
    });
  });
});
