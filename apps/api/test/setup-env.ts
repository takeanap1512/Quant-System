import { config } from 'dotenv';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../../../.env'), quiet: true });

/** Tests never touch the development database: same server, separate "<name>_test" database. */
export function testDatabaseUrl(): string {
  const url = new URL(process.env.DATABASE_URL!);
  if (!url.pathname.endsWith('_test')) url.pathname += '_test';
  return url.toString();
}

process.env.DATABASE_URL = testDatabaseUrl();

// Tests inject quotes directly instead of subscribing to Redis.
process.env.MARKET_FEED = 'none';

// Reconciliation is invoked explicitly by the tests that need it.
process.env.RECONCILE_INTERVAL_MS = '0';

// Rate limits and replay protection use the in-process stores.
process.env.STATE_STORE = 'memory';
