// Entry point for `prisma db seed`.
import { prisma } from '../src/db.js';
import { seedDatabase } from './seed-lib.js';

// `--if-empty` (used by `npm run setup`): seed a new database only. Re-seeding an existing one would
// reset stock and coupons while orders still hold reservations.
const ifEmpty = process.argv.includes('--if-empty');

async function main() {
  if (ifEmpty && (await prisma.product.count()) > 0) {
    console.log(
      'The database already has data: not seeded again (`npm run db:reset` starts fresh).',
    );
    return;
  }
  const { products, customers } = await seedDatabase(prisma);
  console.log(`Seeded ${products} products and ${customers} customers.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
