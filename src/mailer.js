const { email, storeName } = require('./config');

// Names go into email headers, so strip anything that could break them
const clean = (text) => String(text).replace(/[<>"\r\n]/g, '').trim();
const senderName = clean(storeName);

const PROVIDERS = {
  resend: ({ to, subject, html, text }) =>
    fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${email.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${senderName} <${email.from}>`, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(15000),
    }),

  brevo: ({ to, subject, html, text }) =>
    fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': email.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: senderName, email: email.from },
        to: [{ email: to }],
        subject,
        htmlContent: html,
        textContent: text,
      }),
      signal: AbortSignal.timeout(15000),
    }),
};

let warned = false;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Never throws. Returns { sent: true } or { sent: false }.
async function sendEmail({ to, subject, html, text }) {
  const send = PROVIDERS[email.provider];

  if (!send || !email.apiKey || !email.from) {
    if (email.provider && !warned) {
      warned = true;
      console.warn(`EMAIL_PROVIDER "${email.provider}" is not fully set up (it needs a known provider, EMAIL_API_KEY and EMAIL_FROM). Printing emails instead.`);
    }
    console.log(`\n[EMAIL not sent, no provider set up]\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`);
    return { sent: false };
  }

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await send({ to, subject, html, text });
      if (res.ok) return { sent: true };
      const detail = await res.text().catch(() => '');
      console.error(`Email provider error ${res.status}:`, detail.slice(0, 300));
      if (res.status < 500 && res.status !== 429) break; // retrying a rejected request won't help
    } catch (err) {
      console.error('Email request failed:', err.message);
    }
    if (attempt === 1) await wait(2000);
  }
  return { sent: false };
}

module.exports = { sendEmail };
