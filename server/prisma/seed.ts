// Entry point for `prisma db seed`.
import { prisma } from '../src/db.js';
import { seedDatabase } from './seed-lib.js';

seedDatabase(prisma)
  .then(({ products, customers }) =>
    console.log(`Seeded ${products} products and ${customers} customers.`),
  )
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
