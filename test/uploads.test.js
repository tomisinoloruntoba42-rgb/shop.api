const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { start } = require('./helpers');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(20)]);

describe('product photo uploads', () => {
  let t, customer, support, admin;
  before(async () => {
    t = await start({ env: { CLOUDINARY_CLOUD_NAME: 'democloud', CLOUDINARY_API_KEY: 'key123', CLOUDINARY_API_SECRET: 'sekret' } });
    [customer, support, admin] = await Promise.all([t.seed.user(), t.seed.user('SUPPORT'), t.seed.user('ADMIN')]);
  });
  after(() => t.close());

  const upload = (as, type, raw) => t.call('POST', '/admin/uploads/image', { as, raw, headers: type ? { 'Content-Type': type } : {} });

  it('is for admins only', async () => {
    assert.equal((await upload(null, 'image/png', PNG)).status, 401);
    assert.equal((await upload(customer, 'image/png', PNG)).status, 403);
    assert.equal((await upload(support, 'image/png', PNG)).status, 403);
    assert.equal(t.external.cloudinary.length, 0, 'nothing reached the photo service');
  });

  it('accepts JPEG, PNG, GIF and WebP photos and returns the web address', async () => {
    for (const [type, file] of [['image/jpeg', JPG], ['image/png', PNG], ['image/gif', GIF], ['image/webp', WEBP]]) {
      const r = await upload(admin, type, file);
      assert.equal(r.status, 201, type);
      assert.match(r.body.url, /^https:\/\/res\.cloudinary\.com\//);
    }
  });

  it('trusts the file contents, not the label on it', async () => {
    assert.equal((await upload(admin, 'image/png', Buffer.from('<script>alert(1)</script>'))).status, 400);
    assert.equal((await upload(admin, 'image/jpeg', Buffer.from('MZ this is a program'))).status, 400);
    assert.equal((await upload(admin, 'image/png', JPG)).status, 201, 'a real photo with the wrong label is still a photo');
  });

  it('refuses SVG, because SVG files can carry scripts', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    assert.equal((await upload(admin, 'image/svg+xml', svg)).status, 400);
  });

  it('refuses empty bodies and non-image content types', async () => {
    assert.equal((await upload(admin, 'image/png', Buffer.alloc(0))).status, 400);
    assert.equal((await upload(admin, 'application/json', Buffer.from('{"a":1}'))).status, 400);
    assert.equal((await upload(admin, 'application/pdf', Buffer.from('%PDF-1.4'))).status, 400);
  });

  it('refuses photos over 5 MB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]);
    assert.equal((await upload(admin, 'image/png', big)).status, 413);
  });

  it('signs the request to Cloudinary and never sends the secret', async () => {
    t.external.cloudinary.length = 0;
    await upload(admin, 'image/png', PNG);
    const sent = t.external.cloudinary[0];
    assert.equal(sent.url, 'https://api.cloudinary.com/v1_1/democloud/image/upload');
    const f = sent.body;
    assert.equal(f.api_key, 'key123');
    assert.equal(f.folder, 'shop/products');
    const expected = crypto.createHash('sha1').update(`folder=shop/products&timestamp=${f.timestamp}sekret`).digest('hex');
    assert.equal(f.signature, expected);
    assert.ok(!JSON.stringify(sent).includes('sekret'));
    assert.ok(Math.abs(Number(f.timestamp) - Date.now() / 1000) < 60, 'timestamp is current');
  });

  it('reports a problem when the photo service rejects the upload', async () => {
    t.external.cloudinaryStatus = 401;
    const r = await upload(admin, 'image/png', PNG);
    t.external.cloudinaryStatus = 200;
    assert.equal(r.status, 502);
    assert.ok(!r.text.includes('sekret'));
  });
});
