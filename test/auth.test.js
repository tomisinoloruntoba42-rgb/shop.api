const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('accounts and login', () => {
  let t;
  before(async () => {
    t = await start({ env: { EMAIL_PROVIDER: 'brevo', EMAIL_API_KEY: 'brevo-key', EMAIL_FROM: 'accounts@shop.test' } });
  });
  after(() => t.close());

  const good = { name: 'Ada Obi', email: 'ada@example.com', password: 'password123' };

  it('registers a customer and returns a token', async () => {
    const r = await t.call('POST', '/auth/register', { body: good });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.role, 'CUSTOMER');
    assert.ok(r.body.token);
  });

  it('never returns the password or its hash', async () => {
    const r = await t.call('POST', '/auth/register', { body: { ...good, email: 'ada2@example.com' } });
    assert.equal(r.status, 201);
    assert.ok(!r.text.includes('passwordHash'));
    assert.ok(!r.text.includes('password123'));
  });

  it('ignores a role sent by the client, so nobody can sign up as admin', async () => {
    const r = await t.call('POST', '/auth/register', { body: { ...good, email: 'sneaky@example.com', role: 'SUPER_ADMIN' } });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.role, 'CUSTOMER');
    const stored = await t.db.user.findFirst({ where: { email: 'sneaky@example.com' } });
    assert.equal(stored.role, 'CUSTOMER');
  });

  it('stores a hashed password, not the real one', async () => {
    const stored = await t.db.user.findFirst({ where: { email: 'ada@example.com' } });
    assert.notEqual(stored.passwordHash, 'password123');
    assert.match(stored.passwordHash, /^\$2[aby]\$/);
  });

  it('refuses a duplicate email, even in different capitals', async () => {
    const r = await t.call('POST', '/auth/register', { body: { ...good, email: 'ADA@example.com' } });
    assert.equal(r.status, 409);
  });

  it('rejects bad registration details', async () => {
    assert.equal((await t.call('POST', '/auth/register', { body: { ...good, email: 'not-an-email' } })).status, 400);
    assert.equal((await t.call('POST', '/auth/register', { body: { ...good, email: 'x@example.com', password: 'short' } })).status, 400);
    assert.equal((await t.call('POST', '/auth/register', { body: { email: 'y@example.com', password: 'password123' } })).status, 400);
  });

  it('rejects a body that is not valid JSON', async () => {
    const r = await t.call('POST', '/auth/login', { raw: '{oops', headers: { 'Content-Type': 'application/json' } });
    assert.equal(r.status, 400);
  });

  it('logs in with the right password', async () => {
    const r = await t.call('POST', '/auth/login', { body: { email: 'ada@example.com', password: 'password123' } });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
  });

  it('sends a generic forgot-password response and resets the password with a single-use token', async () => {
    const user = await t.seed.user();
    const request = await t.call('POST', '/auth/forgot-password', { body: { email: user.email } });
    assert.equal(request.status, 200);
    assert.match(request.body.message, /If an account exists/);
    assert.ok(!request.text.includes(user.email));

    const email = t.external.mail.at(-1).body.textContent;
    const token = email.match(/reset-password\?token=([a-f0-9]{64})/)[1];
    const stored = await t.db.user.findUnique({ where: { id: user.id } });
    assert.notEqual(stored.passwordResetTokenHash, token);
    assert.ok(stored.passwordResetExpires > new Date());

    const reset = await t.call('POST', '/auth/reset-password', { body: { token, password: 'new-password-123' } });
    assert.equal(reset.status, 200);
    assert.equal((await t.call('POST', '/auth/login', { body: { email: user.email, password: 'new-password-123' } })).status, 200);
    assert.equal((await t.call('POST', '/auth/login', { body: { email: user.email, password: 'password123' } })).status, 401);
    assert.equal((await t.call('POST', '/auth/reset-password', { body: { token, password: 'another-password' } })).status, 400);
    const cleared = await t.db.user.findUnique({ where: { id: user.id } });
    assert.equal(cleared.passwordResetTokenHash, null);
    assert.equal(cleared.passwordResetExpires, null);
  });

  it('does not disclose unknown emails and rejects expired or invalid reset tokens', async () => {
    const unknown = await t.call('POST', '/auth/forgot-password', { body: { email: 'nobody@example.com' } });
    assert.equal(unknown.status, 200);
    assert.match(unknown.body.message, /If an account exists/);

    const user = await t.seed.user();
    const token = require('crypto').randomBytes(32).toString('hex');
    await t.db.user.update({
      where: { id: user.id },
      data: {
        passwordResetTokenHash: require('crypto').createHash('sha256').update(token).digest('hex'),
        passwordResetExpires: new Date(Date.now() - 1000),
      },
    });
    assert.equal((await t.call('POST', '/auth/reset-password', { body: { token, password: 'new-password-123' } })).status, 400);
    assert.equal((await t.call('POST', '/auth/reset-password', { body: { token: 'bad-token', password: 'new-password-123' } })).status, 400);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await t.call('POST', '/auth/login', { body: { email: 'ada@example.com', password: 'wrong-password' } });
    const unknown = await t.call('POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
  });

  it('does not let a banned user log in', async () => {
    const banned = await t.seed.user('CUSTOMER', { isBanned: true });
    const r = await t.call('POST', '/auth/login', { body: { email: banned.email, password: 'password123' } });
    assert.equal(r.status, 401);
  });

  it('protects /auth/me', async () => {
    assert.equal((await t.call('GET', '/auth/me')).status, 401);
    assert.equal((await t.call('GET', '/auth/me', { token: 'garbage' })).status, 401);
    const user = await t.seed.user();
    const r = await t.call('GET', '/auth/me', { as: user });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.email, user.email);
  });

  it('rejects an expired token', async () => {
    const user = await t.seed.user();
    const expired = t.tokenFor(user, { expiresIn: -10 });
    assert.equal((await t.call('GET', '/auth/me', { token: expired })).status, 401);
  });

  it('rejects a token signed with a different secret', async () => {
    const jwt = require('jsonwebtoken');
    const user = await t.seed.user();
    const forged = jwt.sign({ id: user.id, role: 'SUPER_ADMIN' }, 'some-other-secret');
    assert.equal((await t.call('GET', '/auth/me', { token: forged })).status, 401);
  });

  it('takes the role from the database, not from the token', async () => {
    const customer = await t.seed.user('CUSTOMER');
    const jwt = require('jsonwebtoken');
    // A correctly signed token that claims to be an admin
    const lying = jwt.sign({ id: customer.id, role: 'SUPER_ADMIN' }, process.env.JWT_SECRET);
    assert.equal((await t.call('GET', '/admin/users', { token: lying })).status, 403);
  });

  it('stops a banned user at once, even with a valid token', async () => {
    const user = await t.seed.user();
    const token = t.tokenFor(user);
    assert.equal((await t.call('GET', '/auth/me', { token })).status, 200);
    await t.db.user.update({ where: { id: user.id }, data: { isBanned: true } });
    assert.equal((await t.call('GET', '/auth/me', { token })).status, 401);
  });
});
