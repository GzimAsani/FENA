import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/prisma/client.js';

// One client (one connection pool) per process.
const adapter = new PrismaPg({ connectionString: process.env['DATABASE_URL'] });
export const prisma = new PrismaClient({ adapter });

/**
 * Either the normal client or a transaction client. Services accept this, so the same function
 * works on its own (quote) or inside a transaction (order creation).
 */
export type DbClient = typeof prisma | Prisma.TransactionClient;
