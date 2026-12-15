const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('products and categories', () => {
  let t, customer, support, admin, superAdmin, electronics, phone, hidden;
  before(async () => {
    t = await start();
    [customer, support, admin, superAdmin] = await Promise.all(['CUSTOMER', 'SUPPORT', 'ADMIN', 'SUPER_ADMIN'].map((r) => t.seed.user(r)));
    electronics = await t.seed.category({ name: 'Electronics' });
    phone = await t.seed.product({ name: 'Phone Charger', price: 450000, categoryId: electronics.id });
    await t.seed.product({ name: 'Canvas Backpack', price: 2200000, description: 'Roomy bag' });
    await t.seed.product({ name: 'Desk Lamp', price: 1250000 });
    hidden = await t.seed.product({ name: 'Secret Item', isActive: false });
  });
  after(() => t.close());

  describe('browsing (public)', () => {
    it('lists only visible products', async () => {
      const r = await t.call('GET', '/products');
      assert.equal(r.status, 200);
      assert.equal(r.body.total, 3);
      assert.ok(!r.body.data.some((p) => p.name === 'Secret Item'));
    });

    it('searches by name and description, ignoring capitals', async () => {
      assert.equal((await t.call('GET', '/products?q=CHARGER')).body.total, 1);
      assert.equal((await t.call('GET', '/products?q=roomy')).body.total, 1);
    });

    it('filters by category and by price range', async () => {
      assert.equal((await t.call('GET', `/products?categoryId=${electronics.id}`)).body.total, 1);
      const r = await t.call('GET', '/products?minPrice=1000000&maxPrice=1500000');
      assert.deepEqual(r.body.data.map((p) => p.name), ['Desk Lamp']);
    });

    it('sorts by price', async () => {
      const asc = await t.call('GET', '/products?sort=price_asc');
      assert.deepEqual(asc.body.data.map((p) => p.price), [450000, 1250000, 2200000]);
      const desc = await t.call('GET', '/products?sort=price_desc');
      assert.deepEqual(desc.body.data.map((p) => p.price), [2200000, 1250000, 450000]);
    });

    it('pages the results and caps the page size', async () => {
      const r = await t.call('GET', '/products?limit=2&page=2');
      assert.equal(r.body.data.length, 1);
      assert.equal(r.body.totalPages, 2);
      assert.equal((await t.call('GET', '/products?limit=500')).status, 400);
    });

    it('rejects nonsense query values', async () => {
      assert.equal((await t.call('GET', '/products?sort=cheapest')).status, 400);
      assert.equal((await t.call('GET', '/products?page=0')).status, 400);
      assert.equal((await t.call('GET', '/products?minPrice=-5')).status, 400);
    });

    it('includes a rating summary on each product', async () => {
      const r = await t.call('GET', '/products');
      assert.deepEqual(r.body.data[0].rating, { average: null, count: 0 });
    });

    it('shows one product, but hides inactive ones', async () => {
      assert.equal((await t.call('GET', `/products/${phone.id}`)).status, 200);
      assert.equal((await t.call('GET', `/products/${hidden.id}`)).status, 404);
      assert.equal((await t.call('GET', '/products/does-not-exist')).status, 404);
    });
  });

  describe('changing products (staff only)', () => {
    const valid = { name: 'New Item', description: 'Fresh stock', price: 500000, stock: 5 };

    it('turns away visitors, customers and support staff', async () => {
      assert.equal((await t.call('POST', '/products', { body: valid })).status, 401);
      assert.equal((await t.call('POST', '/products', { as: customer, body: valid })).status, 403);
      assert.equal((await t.call('POST', '/products', { as: support, body: valid })).status, 403);
      assert.equal((await t.call('PUT', `/products/${phone.id}`, { as: support, body: { price: 1 } })).status, 403);
      assert.equal((await t.call('DELETE', `/products/${phone.id}`, { as: customer })).status, 403);
    });

    it('lets an admin create a product', async () => {
      const r = await t.call('POST', '/products', { as: admin, body: valid });
      assert.equal(r.status, 201);
      assert.equal(r.body.data.price, 500000);
    });

    it('rejects bad product data', async () => {
      for (const bad of [
        { ...valid, price: -5 },
        { ...valid, price: 10.5 },
        { ...valid, price: '500' },
        { ...valid, stock: -1 },
        { ...valid, name: '' },
        { ...valid, imageUrl: 'not a url' },
        { ...valid, categoryId: 'no-such-category' },
      ]) {
        const r = await t.call('POST', '/products', { as: admin, body: bad });
        assert.ok([400].includes(r.status), `expected 400 for ${JSON.stringify(bad)}, got ${r.status}`);
      }
    });

    it('updates only the fields that are sent', async () => {
      const p = await t.seed.product({ name: 'Old name', price: 100000 });
      const r = await t.call('PUT', `/products/${p.id}`, { as: admin, body: { price: 150000 } });
      assert.equal(r.status, 200);
      assert.equal(r.body.data.price, 150000);
      assert.equal(r.body.data.name, 'Old name');
    });

    it('returns 404 when updating something that does not exist', async () => {
      assert.equal((await t.call('PUT', '/products/nope', { as: admin, body: { price: 1 } })).status, 404);
    });

    it('hides a product instead of deleting it, and can restore it', async () => {
      const p = await t.seed.product({ name: 'Short lived' });
      assert.equal((await t.call('DELETE', `/products/${p.id}`, { as: admin })).status, 204);
      assert.equal((await t.call('GET', `/products/${p.id}`)).status, 404);
      assert.ok(await t.db.product.findUnique({ where: { id: p.id } }), 'the row is still there');
      await t.call('PUT', `/products/${p.id}`, { as: admin, body: { isActive: true } });
      assert.equal((await t.call('GET', `/products/${p.id}`)).status, 200);
    });
  });

  describe('categories', () => {
    it('is readable by everyone', async () => {
      const r = await t.call('GET', '/categories');
      assert.equal(r.status, 200);
      assert.ok(r.body.data.some((c) => c.name === 'Electronics'));
    });

    it('can only be changed by admins', async () => {
      assert.equal((await t.call('POST', '/categories', { body: { name: 'Home' } })).status, 401);
      assert.equal((await t.call('POST', '/categories', { as: customer, body: { name: 'Home' } })).status, 403);
      assert.equal((await t.call('POST', '/categories', { as: support, body: { name: 'Home' } })).status, 403);
      assert.equal((await t.call('POST', '/categories', { as: admin, body: { name: 'Home' } })).status, 201);
    });

    it('refuses duplicate and too-short names', async () => {
      assert.equal((await t.call('POST', '/categories', { as: admin, body: { name: 'Home' } })).status, 409);
      assert.equal((await t.call('POST', '/categories', { as: admin, body: { name: 'x' } })).status, 400);
    });

    it('keeps the products when a category is deleted', async () => {
      const cat = await t.seed.category({ name: 'Doomed' });
      const p = await t.seed.product({ name: 'Survivor', categoryId: cat.id });
      assert.equal((await t.call('DELETE', `/categories/${cat.id}`, { as: superAdmin })).status, 204);
      const after = await t.db.product.findUnique({ where: { id: p.id } });
      assert.equal(after.categoryId, null);
    });
  });
});
