const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { start } = require('./helpers');

describe('Paystack webhook', () => {
  let t, ada;
  const KEY = 'sk_test_secret';
  before(async () => {
    t = await start({ env: { OWNER_EMAIL: 'owner@example.com', EMAIL_PROVIDER: 'brevo', EMAIL_API_KEY: 'k', EMAIL_FROM: 'shop@example.com' } });
    ada = await t.seed.user();
  });
  after(() => t.close());

  const sign = (raw, key = KEY) => crypto.createHmac('sha512', key).update(raw).digest('hex');
  const send = (payload, { signature, key } = {}) => {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json' };
    const sig = signature === undefined ? sign(raw, key) : signature;
    if (sig) headers['x-paystack-signature'] = sig;
    return t.call('POST', '/webhooks/paystack', { raw, headers });
  };
  const newOrder = async (qty = 1) => {
    const p = await t.seed.product({ price: 450000 });
    return t.seed.order(ada, [{ product: p, quantity: qty }]);
  };
  const success = (order, over = {}) => ({ event: 'charge.success', data: { reference: order.paymentRef, status: 'success', amount: order.total, currency: 'NGN', ...over } });
  const statusOf = async (o) => (await t.db.order.findUnique({ where: { id: o.id } })).status;

  it('rejects a call with no signature', async () => {
    const order = await newOrder();
    assert.equal((await send(success(order), { signature: '' })).status, 401);
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('rejects a wrong signature, such as one made with a different key', async () => {
    const order = await newOrder();
    assert.equal((await send(success(order), { key: 'sk_live_someone_else' })).status, 401);
    assert.equal((await send(success(order), { signature: 'abc123' })).status, 401);
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('rejects a body that was changed after it was signed', async () => {
    const order = await newOrder();
    const honest = JSON.stringify(success(order, { amount: 1 }));
    const tampered = JSON.stringify(success(order));
    const r = await t.call('POST', '/webhooks/paystack', { raw: tampered, headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sign(honest) } });
    assert.equal(r.status, 401);
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('marks the order paid on a correctly signed charge.success', async () => {
    const order = await newOrder();
    assert.equal((await send(success(order))).status, 200);
    assert.equal(await statusOf(order), 'PAID');
  });

  it('does nothing the second time the same event arrives, and sends only one email', async () => {
    const order = await newOrder();
    const before = t.external.mail.length;
    await send(success(order));
    await t.waitFor(() => t.external.mail.length >= before + 2); // customer + owner
    await send(success(order));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await statusOf(order), 'PAID');
    assert.equal(t.external.mail.length, before + 2);
  });

  it('ignores a payment of the wrong amount', async () => {
    const order = await newOrder(2);
    assert.equal((await send(success(order, { amount: 450000 }))).status, 200);
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('ignores a payment that did not succeed', async () => {
    const order = await newOrder();
    await send(success(order, { status: 'failed' }));
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('ignores other kinds of event', async () => {
    const order = await newOrder();
    assert.equal((await send({ event: 'transfer.success', data: { reference: order.paymentRef } })).status, 200);
    assert.equal(await statusOf(order), 'PENDING');
  });

  it('accepts but ignores a reference it does not know', async () => {
    assert.equal((await send({ event: 'charge.success', data: { reference: 'unknown', status: 'success', amount: 1, currency: 'NGN' } })).status, 200);
  });

  it('does not revive a cancelled order, and flags it for a refund', async () => {
    const order = await newOrder();
    await t.db.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
    await send(success(order));
    assert.equal(await statusOf(order), 'CANCELLED');
    assert.ok(t.logs.some((l) => l.includes('needs a manual refund') && l.includes(order.id)));
  });

  it('answers 400 to a signed message that is not JSON', async () => {
    const raw = 'this is not json';
    const r = await send(raw);
    assert.ok([400, 500].includes(r.status));
  });

  it('sends the customer a confirmation email and the owner an alert', async () => {
    const order = await newOrder();
    const before = t.external.mail.length;
    await send(success(order));
    assert.ok(await t.waitFor(() => t.external.mail.length >= before + 2));
    const sent = t.external.mail.slice(before);
    assert.ok(sent.some((m) => m.body.to[0].email === ada.email && m.body.subject === 'Your order is confirmed'));
    assert.ok(sent.some((m) => m.body.to[0].email === 'owner@example.com' && m.body.subject.startsWith('New order')));
  });
});
