const crypto = require('crypto');
const { paystackSecretKey } = require('./config');
const { AppError } = require('./errors');

const BASE_URL = 'https://api.paystack.co';

async function paystackRequest(path, options = {}) {
  let res;
  try {
    res = await fetch(BASE_URL + path, {
      ...options,
      headers: {
        Authorization: `Bearer ${paystackSecretKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    console.error('Paystack request failed:', err.message);
    throw new AppError(502, 'Could not reach the payment provider');
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.status) {
    console.error('Paystack error:', res.status, json?.message);
    throw new AppError(502, 'Payment provider error');
  }
  return json.data;
}

// amount is in kobo, which is exactly how we store prices
function initializeTransaction({ email, amount, reference, metadata, callbackUrl }) {
  return paystackRequest('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({ email, amount, reference, currency: 'NGN', metadata, callback_url: callbackUrl }),
  });
}

function verifyTransaction(reference) {
  return paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
}

// Full refund of a transaction. Paystack processes refunds in the background.
function refundTransaction({ reference, note }) {
  return paystackRequest('/refund', {
    method: 'POST',
    body: JSON.stringify({ transaction: reference, merchant_note: note }),
  });
}

// Paystack signs the RAW request body with HMAC-SHA512 using your secret key
function isValidSignature(rawBody, signature) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha512', paystackSecretKey).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { initializeTransaction, verifyTransaction, refundTransaction, isValidSignature };
