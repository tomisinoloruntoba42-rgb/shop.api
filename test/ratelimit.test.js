const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

// These tests use the real limits a live store would use
describe('rate limits', () => {
  let t;
  before(async () => {
    t = await start({ env: { AUTH_RATE_LIMIT: '20', CHECKOUT_RATE_LIMIT: '10', UPLOAD_RATE_LIMIT: '30' } });
  });
  after(() => t.close());

  it('stops repeated login attempts (password guessing)', async () => {
    const statuses = [];
    for (let i = 0; i < 25; i += 1) {
      statuses.push((await t.call('POST', '/auth/login', { body: { email: 'a@example.com', password: 'wrong-guess' } })).status);
    }
    assert.equal(statuses.slice(0, 20).filter((s) => s === 429).length, 0, 'the first 20 attempts are allowed');
    assert.ok(statuses.slice(20).every((s) => s === 429), 'after that, attempts are blocked');
  });

  it('stops repeated checkouts (bots testing stolen cards)', async () => {
    const user = await t.seed.user();
    const product = await t.seed.product({ stock: 1000 });
    const body = {
      items: [{ productId: product.id, quantity: 1 }],
      shippingInfo: { fullName: 'Ada Obi', phone: '08012345678', address: '12 Test Street', city: 'Abuja', state: 'FCT' },
    };
    const statuses = [];
    for (let i = 0; i < 13; i += 1) statuses.push((await t.call('POST', '/checkout', { as: user, body })).status);
    assert.equal(statuses.slice(0, 10).filter((s) => s === 429).length, 0);
    assert.ok(statuses.slice(10).every((s) => s === 429));
  });

  it('does not block ordinary browsing', async () => {
    for (let i = 0; i < 40; i += 1) assert.equal((await t.call('GET', '/products')).status, 200);
  });
});
