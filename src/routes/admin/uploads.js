const router = require('express').Router();
const express = require('express');
const { AppError } = require('../../errors');
const { uploadImage } = require('../../cloudinary');
const { audit } = require('../../audit');

const MAX_BYTES = 5 * 1024 * 1024;

// Looks at the first bytes of the file instead of trusting the name or content type.
// SVG is left out on purpose, because SVG files can carry scripts.
function detectImageType(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// The photo is sent as the request body itself, with an image content type.
// Login and role were already checked by the /admin router before the body is read.
router.post('/image', express.raw({ type: 'image/*', limit: MAX_BYTES }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new AppError(400, 'Send the photo as the request body with an image content type');
    }
    const type = detectImageType(req.body);
    if (!type) throw new AppError(400, 'Only JPEG, PNG, WebP or GIF photos are allowed');

    const url = await uploadImage(req.body, type);
    audit(req, 'upload.image', { bytes: req.body.length });
    res.status(201).json({ url });
  } catch (err) { next(err); }
});

module.exports = router;
