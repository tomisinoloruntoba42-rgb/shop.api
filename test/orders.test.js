const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe("customers' own orders", () => {
  let t, ada, bola, support, admin, expireStaleOrders;
  before(async () => {
    t = await start();
    ({ expireStaleOrders } = require('../src/jobs/expireOrders')); // loaded after the fake database is in place
    [ada, bola, support, admin] = await Promise.all([t.seed.user(), t.seed.user(), t.seed.user('SUPPORT'), t.seed.user('ADMIN')]);
  });
  after(() => t.close());

  const stockOf = async (p) => (await t.db.product.findUnique({ where: { id: p.id } })).stock;
  const statusOf = async (o) => (await t.db.order.findUnique({ where: { id: o.id } })).status;

  describe('viewing', () => {
    it('lists only my own orders', async () => {
      const p = await t.seed.product();
      const mine = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      await t.seed.order(bola, [{ product: p, quantity: 1 }]);
      const r = await t.call('GET', '/orders/my-orders', { as: ada });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.data.map((o) => o.id), [mine.id]);
    });

    it('needs a login', async () => {
      assert.equal((await t.call('GET', '/orders/my-orders')).status, 401);
    });

    it("lets me open my order, but another customer's order looks like it doesn't exist", async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      assert.equal((await t.call('GET', `/orders/${order.id}`, { as: ada })).status, 200);
      assert.equal((await t.call('GET', `/orders/${order.id}`, { as: bola })).status, 404);
    });

    it('lets staff open any order', async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      assert.equal((await t.call('GET', `/orders/${order.id}`, { as: support })).status, 200);
      assert.equal((await t.call('GET', `/orders/${order.id}`, { as: admin })).status, 200);
    });
  });

  describe('cancelling', () => {
    it('cancels my unpaid order and puts the stock back', async () => {
      const p = await t.seed.product({ stock: 5 });
      const order = await t.seed.order(ada, [{ product: p, quantity: 2 }]);
      await t.db.product.update({ where: { id: p.id }, data: { stock: { decrement: 2 } } }); // reserved at checkout
      assert.equal(await stockOf(p), 3);
      const r = await t.call('POST', `/orders/${order.id}/cancel`, { as: ada });
      assert.equal(r.status, 200);
      assert.equal(await statusOf(order), 'CANCELLED');
      assert.equal(await stockOf(p), 5);
    });

    it('does not put stock back twice', async () => {
      const p = await t.seed.product({ stock: 5 });
      const order = await t.seed.order(ada, [{ product: p, quantity: 2 }]);
      await t.call('POST', `/orders/${order.id}/cancel`, { as: ada });
      const again = await t.call('POST', `/orders/${order.id}/cancel`, { as: ada });
      assert.equal(again.status, 409);
      assert.equal(await stockOf(p), 7, 'only one restock');
    });

    it('will not cancel an order that was already paid', async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }], { status: 'PAID' });
      assert.equal((await t.call('POST', `/orders/${order.id}/cancel`, { as: ada })).status, 409);
      assert.equal(await statusOf(order), 'PAID');
    });

    it("will not cancel someone else's order", async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      assert.equal((await t.call('POST', `/orders/${order.id}/cancel`, { as: bola })).status, 404);
      assert.equal(await statusOf(order), 'PENDING');
    });
  });

  describe('confirming payment with Paystack', () => {
    const paid = (order, over = {}) => ({ status: 'success', amount: order.total, currency: 'NGN', ...over });

    it('marks the order paid when Paystack says it was paid in full', async () => {
      const p = await t.seed.product({ price: 450000 });
      const order = await t.seed.order(ada, [{ product: p, quantity: 2 }]);
      t.external.paystack.verifyData[order.paymentRef] = paid(order);
      const r = await t.call('POST', `/orders/${order.id}/verify-payment`, { as: ada });
      assert.deepEqual(r.body, { status: 'PAID', paid: true });
      assert.equal(await statusOf(order), 'PAID');
    });

    it('leaves the order unpaid when Paystack has no successful payment', async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      const r = await t.call('POST', `/orders/${order.id}/verify-payment`, { as: ada });
      assert.deepEqual(r.body, { status: 'PENDING', paid: false });
    });

    it('does not accept a payment for the wrong amount', async () => {
      const p = await t.seed.product({ price: 450000 });
      const order = await t.seed.order(ada, [{ product: p, quantity: 2 }]);
      t.external.paystack.verifyData[order.paymentRef] = paid(order, { amount: 100 });
      const r = await t.call('POST', `/orders/${order.id}/verify-payment`, { as: ada });
      assert.equal(r.body.paid, false);
      assert.equal(await statusOf(order), 'PENDING');
    });

    it('does not accept a payment in the wrong currency', async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      t.external.paystack.verifyData[order.paymentRef] = paid(order, { currency: 'USD' });
      const r = await t.call('POST', `/orders/${order.id}/verify-payment`, { as: ada });
      assert.equal(r.body.paid, false);
    });

    it("will not check someone else's order", async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      assert.equal((await t.call('POST', `/orders/${order.id}/verify-payment`, { as: bola })).status, 404);
    });

    it('never un-pays an order that has moved on', async () => {
      const p = await t.seed.product();
      const order = await t.seed.order(ada, [{ product: p, quantity: 1 }], { status: 'SHIPPED' });
      const r = await t.call('POST', `/orders/${order.id}/verify-payment`, { as: ada });
      assert.equal(r.body.status, 'SHIPPED');
    });
  });

  describe('abandoned checkouts', () => {
    it('cancels old unpaid orders and releases their stock, but leaves recent and paid ones', async () => {
      const p = await t.seed.product({ stock: 10 });
      const old = new Date(Date.now() - 45 * 60 * 1000);
      const stale = await t.seed.order(ada, [{ product: p, quantity: 3 }], { createdAt: old });
      const fresh = await t.seed.order(ada, [{ product: p, quantity: 1 }]);
      const paidOld = await t.seed.order(ada, [{ product: p, quantity: 1 }], { createdAt: old, status: 'PAID' });
      await expireStaleOrders();
      assert.equal(await statusOf(stale), 'CANCELLED');
      assert.equal(await statusOf(fresh), 'PENDING');
      assert.equal(await statusOf(paidOld), 'PAID');
      assert.equal(await stockOf(p), 13, 'the 3 held by the stale order came back');
    });
  });
});
