const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('checkout', () => {
  let t, ada, bola, address;
  const shipping = { fullName: 'Ada Obi', phone: '08012345678', address: '12 Test Street', city: 'Abuja', state: 'FCT' };

  before(async () => {
    t = await start();
    ada = await t.seed.user('CUSTOMER');
    bola = await t.seed.user('CUSTOMER');
    address = await t.seed.address(ada, { city: 'Lagos' });
  });
  after(() => t.close());
  beforeEach(() => { t.external.paystack.failInit = false; t.external.paystack.init.length = 0; });

  const stockOf = async (p) => (await t.db.product.findUnique({ where: { id: p.id } })).stock;

  it('needs a login', async () => {
    const p = await t.seed.product();
    const r = await t.call('POST', '/checkout', { body: { items: [{ productId: p.id, quantity: 1 }], shippingInfo: shipping } });
    assert.equal(r.status, 401);
  });

  it('prices the order from the database, ignoring any price the client sends', async () => {
    const p = await t.seed.product({ price: 450000, stock: 10 });
    const r = await t.call('POST', '/checkout', {
      as: ada,
      body: { items: [{ productId: p.id, quantity: 2, price: 1, unitPrice: 1 }], shippingInfo: shipping, total: 1 },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.order.total, 900000);
    assert.equal(r.body.order.items[0].unitPrice, 450000);
  });

  it('adds up several products and merges repeated lines', async () => {
    const a = await t.seed.product({ price: 100000, stock: 10 });
    const b = await t.seed.product({ price: 250000, stock: 10 });
    const r = await t.call('POST', '/checkout', {
      as: ada,
      body: { items: [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 2 }, { productId: a.id, quantity: 2 }], shippingInfo: shipping },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.order.total, 3 * 100000 + 2 * 250000);
    assert.equal(r.body.order.items.length, 2);
  });

  it('reserves stock and starts as a pending, unpaid order', async () => {
    const p = await t.seed.product({ stock: 5 });
    const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 3 }], shippingInfo: shipping } });
    assert.equal(r.status, 201);
    assert.equal(r.body.order.status, 'PENDING');
    assert.equal(await stockOf(p), 2);
  });

  it('asks Paystack for the right amount in kobo and naira, and returns the payment link', async () => {
    const p = await t.seed.product({ price: 450000, stock: 5 });
    const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 2 }], shippingInfo: shipping } });
    const sent = t.external.paystack.init[0];
    assert.equal(sent.headers.Authorization, 'Bearer sk_test_secret');
    assert.equal(sent.body.amount, 900000);
    assert.equal(sent.body.currency, 'NGN');
    assert.equal(sent.body.email, ada.email);
    assert.match(sent.body.callback_url, /^http:\/\/localhost:5173\/orders\/.+/);
    assert.equal(r.body.paymentUrl, `https://checkout.paystack.test/${sent.body.reference}`);
    assert.equal(r.body.order.paymentRef, sent.body.reference);
  });

  it('refuses to oversell: not enough stock is a 409 and nothing is reserved', async () => {
    const plenty = await t.seed.product({ stock: 10 });
    const scarce = await t.seed.product({ stock: 1 });
    const r = await t.call('POST', '/checkout', {
      as: ada,
      body: { items: [{ productId: plenty.id, quantity: 2 }, { productId: scarce.id, quantity: 2 }], shippingInfo: shipping },
    });
    assert.equal(r.status, 409);
    assert.equal(await stockOf(plenty), 10, 'the first product must be put back when the second fails');
    assert.equal(await stockOf(scarce), 1);
    assert.equal(await t.db.order.count({ where: { userId: ada.id, total: 200000 + 200000 } }), 0);
  });

  it('refuses unknown or hidden products', async () => {
    const hidden = await t.seed.product({ isActive: false });
    assert.equal((await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: hidden.id, quantity: 1 }], shippingInfo: shipping } })).status, 400);
    assert.equal((await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: 'nope', quantity: 1 }], shippingInfo: shipping } })).status, 400);
  });

  it('rejects silly quantities and empty carts', async () => {
    const p = await t.seed.product({ stock: 500 });
    for (const items of [[], [{ productId: p.id, quantity: 0 }], [{ productId: p.id, quantity: -2 }], [{ productId: p.id, quantity: 1.5 }], [{ productId: p.id, quantity: 101 }]]) {
      const r = await t.call('POST', '/checkout', { as: ada, body: { items, shippingInfo: shipping } });
      assert.equal(r.status, 400, JSON.stringify(items));
    }
  });

  it('rejects incomplete delivery details', async () => {
    const p = await t.seed.product();
    const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 1 }], shippingInfo: { ...shipping, phone: '1' } } });
    assert.equal(r.status, 400);
  });

  it('rejects an order total that is too large to store', async () => {
    const p = await t.seed.product({ price: 1_500_000_000, stock: 5 });
    const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 2 }], shippingInfo: shipping } });
    assert.equal(r.status, 400);
    assert.equal(await stockOf(p), 5);
  });

  it('cancels the order and gives the stock back if Paystack fails', async () => {
    const p = await t.seed.product({ stock: 5 });
    t.external.paystack.failInit = true;
    const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 2 }], shippingInfo: shipping } });
    assert.equal(r.status, 502);
    assert.equal(await stockOf(p), 5);
    const orders = await t.db.order.findMany({ where: { userId: ada.id }, orderBy: { createdAt: 'desc' } });
    assert.ok(orders.some((o) => o.status === 'CANCELLED'));
  });

  describe('with a saved address', () => {
    it('copies the saved address into the order', async () => {
      const p = await t.seed.product();
      const r = await t.call('POST', '/checkout', { as: ada, body: { items: [{ productId: p.id, quantity: 1 }], addressId: address.id } });
      assert.equal(r.status, 201);
      assert.equal(r.body.order.shippingInfo.city, 'Lagos');
      // Editing the address later must not change the old order
      await t.db.address.update({ where: { id: address.id }, data: { city: 'Kano' } });
      const stored = await t.db.order.findUnique({ where: { id: r.body.order.id } });
      assert.equal(stored.shippingInfo.city, 'Lagos');
    });

    it("won't use someone else's address", async () => {
      const p = await t.seed.product();
      const r = await t.call('POST', '/checkout', { as: bola, body: { items: [{ productId: p.id, quantity: 1 }], addressId: address.id } });
      assert.equal(r.status, 404);
    });

    it('needs exactly one of addressId or shippingInfo', async () => {
      const p = await t.seed.product();
      const items = [{ productId: p.id, quantity: 1 }];
      assert.equal((await t.call('POST', '/checkout', { as: ada, body: { items } })).status, 400);
      assert.equal((await t.call('POST', '/checkout', { as: ada, body: { items, addressId: address.id, shippingInfo: shipping } })).status, 400);
    });
  });
});
