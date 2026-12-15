const { z } = require('zod');

// Used for saved addresses and for the shipping details on a checkout
const shippingSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(7).max(20),
  address: z.string().trim().min(5).max(200),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
});

module.exports = { shippingSchema };
