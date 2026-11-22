// Creates the "canteen" database (if missing) and one schema per service.
// Usage: node scripts/db-setup.js [--reset]   (--reset drops the schemas first)
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const config = require('../shared/config');

const SCHEMAS = [
  ['auth', 'services/auth/schema.sql'],
  ['menu', 'services/menu/schema.sql'],
  ['orders', 'services/order/schema.sql'],
  ['queue', 'services/queue/schema.sql'],
  ['notify', 'services/notification/schema.sql'],
];

async function ensureDatabase() {
  const target = new URL(config.DATABASE_URL);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  const adminUrl = new URL(config.DATABASE_URL);
  adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!rowCount) {
      await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
      console.log(`Created database "${dbName}"`);
    } else {
      console.log(`Database "${dbName}" already exists`);
    }
  } finally {
    await admin.end();
  }
}

async function main() {
  const reset = process.argv.includes('--reset');
  await ensureDatabase();
  const client = new Client({ connectionString: config.DATABASE_URL });
  await client.connect();
  try {
    if (reset) {
      for (const [schema] of SCHEMAS) {
        await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        console.log(`Dropped schema ${schema}`);
      }
    }
    for (const [schema, file] of SCHEMAS) {
      await client.query(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
      const { rows } = await client.query(
        'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name',
        [schema]
      );
      console.log(`Schema ${schema.padEnd(7)} ready: ${rows.map((r) => r.table_name).join(', ')}`);
    }
    console.log('Database setup complete. (The Reporting service owns no tables.)');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('\nDatabase setup failed:', err.message);
  if (/password authentication|ECONNREFUSED|role .* does not exist/i.test(err.message)) {
    console.error('Check that PostgreSQL is running and DATABASE_URL in .env has the right user/password.');
  }
  process.exit(1);
});
