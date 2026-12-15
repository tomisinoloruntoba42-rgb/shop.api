const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

// When the API runs on a hosting platform, all traffic arrives through the platform's proxy.
// With TRUST_PROXY=1, each visitor must still get their own rate limit.
describe('rate limits behind a hosting proxy (TRUST_PROXY=1)', () => {
  let t;
  before(async () => { t = await start({ env: { TRUST_PROXY: '1', AUTH_RATE_LIMIT: '3' } }); });
  after(() => t.close());

  const login = (ip) => t.call('POST', '/auth/login', { body: { email: 'a@example.com', password: 'wrong' }, headers: { 'X-Forwarded-For': ip } });

  it('counts each visitor separately, so one noisy visitor cannot lock everyone out', async () => {
    for (let i = 0; i < 3; i += 1) assert.equal((await login('203.0.113.10')).status, 401);
    assert.equal((await login('203.0.113.10')).status, 429, 'the noisy visitor is blocked');
    assert.equal((await login('203.0.113.77')).status, 401, 'a different visitor is not');
  });
});
