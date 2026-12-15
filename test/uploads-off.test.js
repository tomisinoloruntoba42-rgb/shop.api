const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('photo uploads without Cloudinary settings', () => {
  let t, admin;
  before(async () => { t = await start(); admin = await t.seed.user('ADMIN'); });
  after(() => t.close());

  it('say plainly that uploads are not set up, and send nothing anywhere', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
    const r = await t.call('POST', '/admin/uploads/image', { as: admin, raw: png, headers: { 'Content-Type': 'image/png' } });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /not set up/);
    assert.equal(t.external.cloudinary.length, 0);
  });
});
