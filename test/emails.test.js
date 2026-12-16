const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('order emails (Brevo)', () => {
  let t, templates, sendEmail, customer, product, order;
  const orderTemplateNames = ['orderPaid', 'orderShipped', 'orderDelivered', 'orderRefunded', 'ownerNewOrder'];
  before(async () => {
    t = await start({ env: { EMAIL_PROVIDER: 'brevo', EMAIL_API_KEY: 'brevo-key', EMAIL_FROM: 'orders@shop.test' } });
    templates = require('../src/emails/templates');
    ({ sendEmail } = require('../src/mailer'));
    customer = await t.seed.user('CUSTOMER', { name: 'Ada <b>Obi</b>' });
    product = await t.seed.product({ name: 'Charger <script>alert(1)</script>', price: 450000 });
    order = await t.db.order.findUnique({
      where: { id: (await t.seed.order(customer, [{ product, quantity: 2 }], { status: 'PAID' })).id },
      include: { user: { select: { name: true, email: true } }, items: { include: { product: { select: { name: true } } } } },
    });
  });
  after(() => t.close());
  beforeEach(() => { t.external.mail.length = 0; t.external.mailStatus = 200; });

  describe('wording and safety', () => {
    it('escapes anything a customer typed, in the HTML version', () => {
      for (const make of orderTemplateNames.map((name) => templates[name])) {
        const { html } = make(order);
        assert.ok(!html.includes('<script>'), 'raw script tag');
        assert.ok(!html.includes('<b>Obi</b>'), 'raw bold tag');
        assert.ok(html.includes('&lt;script&gt;') || !html.includes('Charger'), 'escaped form');
      }
    });

    it('has the right subject for each message', () => {
      assert.equal(templates.orderPaid(order).subject, 'Your order is confirmed');
      assert.equal(templates.orderShipped(order).subject, 'Your order is on its way');
      assert.equal(templates.orderDelivered(order).subject, 'Your order was delivered');
      assert.equal(templates.orderRefunded(order).subject, 'Your refund is on its way');
      assert.equal(templates.ownerNewOrder(order).subject, 'New order: ₦9,000');
    });

    it('shows the items, the total in naira and a link to the order', () => {
      const { html, text } = templates.orderPaid(order);
      for (const body of [html, text]) {
        assert.ok(body.includes('₦9,000'));
        assert.ok(body.includes('12 Test Street'));
      }
      assert.ok(html.includes(`http://localhost:5173/orders/${order.id}`));
      assert.ok(text.includes(`http://localhost:5173/orders/${order.id}`));
    });

    it('always includes a plain-text version', () => {
      for (const make of orderTemplateNames.map((name) => templates[name])) {
        const { text } = make(order);
        assert.ok(text.length > 50 && !text.includes('<table') && !text.includes('<html'), 'text version is plain text, not markup');
      }
    });

    it('escapes customer-controlled values in password reset emails', () => {
      const { html, text } = templates.passwordReset({
        name: '<Ada>',
        url: 'https://shop.test/reset-password?token=abc&next=<script>',
      });
      assert.ok(html.includes('&lt;Ada&gt;'));
      assert.ok(!html.includes('<script>'));
      assert.ok(html.includes('&amp;next=&lt;script&gt;'));
      assert.ok(text.includes('https://shop.test/reset-password?token=abc&next=<script>'));
    });

    it('refund emails state the amount and skip the progress bar', () => {
      const { html, text } = templates.orderRefunded(order);
      assert.ok(text.includes('₦9,000'));
      assert.ok(!html.includes('Delivered</div>'));
    });

    it('links the owner alert to the admin dashboard', () => {
      assert.ok(templates.ownerNewOrder(order).html.includes('/admin/orders'));
    });
  });

  describe('sending through Brevo', () => {
    const message = { to: 'ada@example.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' };

    it('sends a correctly formed request with the key in a header', async () => {
      const r = await sendEmail(message);
      assert.deepEqual(r, { sent: true });
      const sent = t.external.mail[0];
      assert.equal(sent.url, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(sent.headers['api-key'], 'brevo-key');
      assert.deepEqual(sent.body.sender, { name: 'Test Shop', email: 'orders@shop.test' });
      assert.deepEqual(sent.body.to, [{ email: 'ada@example.com' }]);
      assert.equal(sent.body.htmlContent, '<p>Hi</p>');
      assert.equal(sent.body.textContent, 'Hi');
    });

    it('does not retry when the provider rejects the request', async () => {
      t.external.mailStatus = 400;
      assert.deepEqual(await sendEmail(message), { sent: false });
      assert.equal(t.external.mail.length, 1);
    });

    it('tries once more when the provider has a server error, then gives up quietly', async () => {
      t.external.mailStatus = 500;
      assert.deepEqual(await sendEmail(message), { sent: false });
      assert.equal(t.external.mail.length, 2);
    });
  });

  describe('when email breaks', () => {
    it('a payment still goes through', async () => {
      t.external.mailStatus = 400;
      const crypto = require('crypto');
      const p = await t.seed.product({ price: 100000 });
      const o = await t.seed.order(customer, [{ product: p, quantity: 1 }]);
      const raw = JSON.stringify({ event: 'charge.success', data: { reference: o.paymentRef, status: 'success', amount: o.total, currency: 'NGN' } });
      const sig = crypto.createHmac('sha512', 'sk_test_secret').update(raw).digest('hex');
      const r = await t.call('POST', '/webhooks/paystack', { raw, headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig } });
      assert.equal(r.status, 200);
      assert.equal((await t.db.order.findUnique({ where: { id: o.id } })).status, 'PAID');
    });
  });
});
