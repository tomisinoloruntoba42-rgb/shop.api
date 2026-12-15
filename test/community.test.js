const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

let t;
before(async () => { t = await start(); });
after(() => t.close());

describe('reviews', () => {
  let buyer, other, admin, product;
  before(async () => {
    [buyer, other, admin] = await Promise.all([t.seed.user('CUSTOMER', { name: 'Ada Obi' }), t.seed.user(), t.seed.user('ADMIN')]);
    product = await t.seed.product({ name: 'Charger' });
    await t.seed.order(buyer, [{ product, quantity: 1 }], { status: 'DELIVERED' });
  });

  const post = (as, body, id = product.id) => t.call('POST', `/products/${id}/reviews`, { as, body });

  it('can be read by anyone, showing a first name only', async () => {
    await post(buyer, { rating: 5, comment: 'Great' });
    const r = await t.call('GET', `/products/${product.id}/reviews`);
    assert.equal(r.status, 200);
    assert.equal(r.body.data[0].reviewer, 'Ada');
    assert.ok(!r.text.includes(buyer.email));
    assert.ok(!r.text.includes('Obi'));
  });

  it('needs a login to write', async () => {
    assert.equal((await t.call('POST', `/products/${product.id}/reviews`, { body: { rating: 5 } })).status, 401);
  });

  it('is limited to customers who bought the product', async () => {
    const r = await post(other, { rating: 5 });
    assert.equal(r.status, 403);
    assert.equal((await post(admin, { rating: 5 })).status, 403);
  });

  it("does not count unpaid, cancelled or refunded orders as a purchase", async () => {
    for (const status of ['PENDING', 'CANCELLED', 'REFUNDED']) {
      const user = await t.seed.user();
      const p = await t.seed.product();
      await t.seed.order(user, [{ product: p, quantity: 1 }], { status });
      assert.equal((await post(user, { rating: 4 }, p.id)).status, 403, status);
    }
  });

  it('allows one review per product', async () => {
    const r = await post(buyer, { rating: 3 });
    assert.equal(r.status, 409);
  });

  it('only accepts whole-number ratings from 1 to 5', async () => {
    const user = await t.seed.user();
    const p = await t.seed.product();
    await t.seed.order(user, [{ product: p, quantity: 1 }], { status: 'PAID' });
    for (const rating of [0, 6, 4.5, '5', null]) {
      assert.equal((await post(user, { rating }, p.id)).status, 400, String(rating));
    }
    assert.equal((await post(user, { rating: 5, comment: 'x'.repeat(1001) }, p.id)).status, 400);
    assert.equal((await post(user, { rating: 5 }, p.id)).status, 201);
  });

  it('shows the average and count on the product', async () => {
    const r = await t.call('GET', `/products/${product.id}`);
    assert.deepEqual(r.body.data.rating, { average: 5, count: 1 });
  });

  it('can be edited only by the author', async () => {
    const review = await t.db.review.findFirst({ where: { userId: buyer.id, productId: product.id } });
    assert.equal((await t.call('PUT', `/reviews/${review.id}`, { as: other, body: { rating: 1 } })).status, 404);
    const r = await t.call('PUT', `/reviews/${review.id}`, { as: buyer, body: { rating: 4 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.rating, 4);
    assert.equal((await t.call('PUT', `/reviews/${review.id}`, { as: buyer, body: {} })).status, 400);
  });

  it('can be deleted by the author or by an admin, but not by other customers', async () => {
    const review = await t.db.review.findFirst({ where: { userId: buyer.id, productId: product.id } });
    assert.equal((await t.call('DELETE', `/reviews/${review.id}`, { as: other })).status, 404);
    assert.equal((await t.call('DELETE', `/reviews/${review.id}`, { as: admin })).status, 204);
    assert.equal(await t.db.review.count({ where: { id: review.id } }), 0);
  });
});

describe('saved addresses', () => {
  let ada, bola;
  const body = { fullName: 'Ada Obi', phone: '08012345678', address: '12 Test Street', city: 'Abuja', state: 'FCT' };
  before(async () => { [ada, bola] = await Promise.all([t.seed.user(), t.seed.user()]); });

  it('needs a login', async () => {
    assert.equal((await t.call('GET', '/addresses')).status, 401);
    assert.equal((await t.call('POST', '/addresses', { body })).status, 401);
  });

  it('makes the first address the default and moves the default when asked', async () => {
    const first = await t.call('POST', '/addresses', { as: ada, body });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.isDefault, true);
    const second = await t.call('POST', '/addresses', { as: ada, body: { ...body, city: 'Lagos', isDefault: true } });
    assert.equal(second.body.data.isDefault, true);
    const list = await t.call('GET', '/addresses', { as: ada });
    assert.deepEqual(list.body.data.map((a) => [a.city, a.isDefault]), [['Lagos', true], ['Abuja', false]]);
  });

  it('keeps one default at all times, even when the default is deleted', async () => {
    const list = (await t.call('GET', '/addresses', { as: ada })).body.data;
    const def = list.find((a) => a.isDefault);
    assert.equal((await t.call('DELETE', `/addresses/${def.id}`, { as: ada })).status, 204);
    const after = (await t.call('GET', '/addresses', { as: ada })).body.data;
    assert.equal(after.length, 1);
    assert.equal(after[0].isDefault, true);
  });

  it("never shows or changes another customer's addresses", async () => {
    const mine = (await t.call('GET', '/addresses', { as: ada })).body.data[0];
    assert.deepEqual((await t.call('GET', '/addresses', { as: bola })).body.data, []);
    assert.equal((await t.call('PUT', `/addresses/${mine.id}`, { as: bola, body: { city: 'Kano' } })).status, 404);
    assert.equal((await t.call('POST', `/addresses/${mine.id}/default`, { as: bola })).status, 404);
    assert.equal((await t.call('DELETE', `/addresses/${mine.id}`, { as: bola })).status, 404);
    assert.equal((await t.db.address.findUnique({ where: { id: mine.id } })).city, 'Abuja');
  });

  it('rejects incomplete details and empty edits', async () => {
    assert.equal((await t.call('POST', '/addresses', { as: ada, body: { ...body, phone: '1' } })).status, 400);
    const mine = (await t.call('GET', '/addresses', { as: ada })).body.data[0];
    assert.equal((await t.call('PUT', `/addresses/${mine.id}`, { as: ada, body: {} })).status, 400);
    assert.equal((await t.call('PUT', `/addresses/${mine.id}`, { as: ada, body: { city: 'Kano' } })).status, 200);
  });

  it('stops at ten addresses', async () => {
    const user = await t.seed.user();
    for (let i = 0; i < 10; i += 1) assert.equal((await t.call('POST', '/addresses', { as: user, body })).status, 201);
    assert.equal((await t.call('POST', '/addresses', { as: user, body })).status, 400);
  });
});
