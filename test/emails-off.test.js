const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers');

describe('emails with no provider set up', () => {
  let t, sendEmail;
  before(async () => { t = await start(); ({ sendEmail } = require('../src/mailer')); });
  after(() => t.close());

  it('print the email in the terminal and send nothing', async () => {
    const r = await sendEmail({ to: 'ada@example.com', subject: 'Your order is confirmed', html: '<p>x</p>', text: 'Plain text body' });
    assert.deepEqual(r, { sent: false });
    assert.equal(t.external.mail.length, 0);
    assert.ok(t.logs.some((l) => l.includes('To: ada@example.com') && l.includes('Subject: Your order is confirmed') && l.includes('Plain text body')));
  });
});
