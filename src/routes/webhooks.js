const router = require('express').Router();
const express = require('express');
const prisma = require('../db');
const { isValidSignature } = require('../paystack');
const { confirmPayment } = require('../services/orders');

// No login here: Paystack proves it's really them with a cryptographic signature.
// express.raw keeps the body untouched, which the signature check needs.
router.post('/paystack', express.raw({ type: 'application/json', limit: '100kb' }), async (req, res) => {
  if (!isValidSignature(req.body, req.headers['x-paystack-signature'])) {
    return res.status(401).end();
  }

  try {
    const event = JSON.parse(req.body.toString('utf8'));
    if (event.event === 'charge.success') {
      const order = await prisma.order.findUnique({ where: { paymentRef: event.data.reference } });
      if (order) await confirmPayment(order, event.data);
    }
    res.sendStatus(200);
  } catch (err) {
    console.error('Webhook error:', err.message);
    res.sendStatus(500); // Paystack will retry
  }
});

module.exports = router;
