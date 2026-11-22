const { Pool, types } = require('pg');
const config = require('./config');

// numeric -> JS number (money is small enough), date -> plain 'YYYY-MM-DD' string
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
types.setTypeParser(1082, (v) => v);

function createPool() {
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
  pool.on('error', (err) => console.error('Postgres pool error:', err.message));
  return pool;
}

async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
