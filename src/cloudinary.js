const crypto = require('crypto');
const { cloudinary } = require('./config');
const { AppError } = require('./errors');

const isConfigured = () => Boolean(cloudinary.cloudName && cloudinary.apiKey && cloudinary.apiSecret);

// Cloudinary wants the settings sorted by name, joined with &, plus your secret, then hashed with SHA-1
function sign(params, secret) {
  const toSign = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
  return crypto.createHash('sha1').update(toSign + secret).digest('hex');
}

// Sends one photo to Cloudinary and returns its web address
async function uploadImage(buffer, mimeType) {
  if (!isConfigured()) throw new AppError(503, 'Photo uploads are not set up yet');

  const params = { folder: 'shop/products', timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType }), 'upload');
  form.append('api_key', cloudinary.apiKey);
  form.append('timestamp', String(params.timestamp));
  form.append('folder', params.folder);
  form.append('signature', sign(params, cloudinary.apiSecret));

  let res;
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${cloudinary.cloudName}/image/upload`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    console.error('Cloudinary request failed:', err.message);
    throw new AppError(502, 'Could not reach the photo service');
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.secure_url) {
    console.error('Cloudinary error:', res.status, json?.error?.message);
    throw new AppError(502, 'The photo service rejected the upload');
  }
  return json.secure_url;
}

module.exports = { uploadImage, sign, isConfigured };
