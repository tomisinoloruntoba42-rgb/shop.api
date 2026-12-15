require('dotenv').config();
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const email = process.env.SEED_ADMIN_EMAIL?.toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password || password.length < 8) {
    throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (8+ chars) in .env first');
  }

  // Your owner account. Registration can only ever create customers.
  await prisma.user.upsert({
    where: { email },
    update: { role: 'SUPER_ADMIN' },
    create: {
      email,
      name: 'Store Owner',
      role: 'SUPER_ADMIN',
      passwordHash: await bcrypt.hash(password, 12),
    },
  });

  // Sample data so you have something to browse. Set SEED_SAMPLE_DATA=false for a real store.
  if (process.env.SEED_SAMPLE_DATA === 'false') {
    console.log(`Seed complete. Admin account: ${email} (no sample data)`);
    return;
  }

  // Sample data (prices in kobo/cents)
  const electronics = await prisma.category.upsert({
    where: { name: 'Electronics' }, update: {}, create: { name: 'Electronics' },
  });
  const fashion = await prisma.category.upsert({
    where: { name: 'Fashion' }, update: {}, create: { name: 'Fashion' },
  });

  if ((await prisma.product.count()) === 0) {
    await prisma.product.createMany({
      data: [
        { name: 'Wireless Earbuds', description: 'Bluetooth earbuds with charging case', price: 1500000, stock: 40, categoryId: electronics.id },
        { name: 'Phone Charger 20W', description: 'Fast USB-C wall charger', price: 450000, stock: 100, categoryId: electronics.id },
        { name: 'Classic T-Shirt', description: '100% cotton crew neck tee', price: 800000, stock: 60, categoryId: fashion.id },
        { name: 'Canvas Backpack', description: 'Durable everyday backpack', price: 2200000, stock: 25, categoryId: fashion.id },
      ],
    });
  }

  console.log(`Seed complete. Admin account: ${email}`);
}

main()
  .catch((e) => { console.error(e.message); process.exit(1); })
  .finally(() => prisma.$disconnect());
