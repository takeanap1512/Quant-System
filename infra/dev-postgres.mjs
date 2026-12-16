// Runs a native PostgreSQL 16 for local development without Docker or WSL.
// Matches the DATABASE_URL in .env.example. Data lives in infra/.pgdata (git-ignored).
// Usage: pnpm db:local   (Ctrl+C to stop)
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '.pgdata');
const firstRun = !existsSync(join(dataDir, 'PG_VERSION'));

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'qts',
  password: 'qts_dev_password',
  port: 5433,
  persistent: true,
  onLog: () => {},
  onError: (message) => console.error(String(message)),
});

if (firstRun) await pg.initialise();
await pg.start();
if (firstRun) await pg.createDatabase('qts');
console.log('PostgreSQL ready on localhost:5433 (database qts)');

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
