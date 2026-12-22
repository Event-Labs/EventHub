const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

async function main() {
  const isRollback = process.argv.includes('--down');
  const sqlFile = isRollback
    ? '20261221_payment_refund_security_hardening_down.sql'
    : '20261221_payment_refund_security_hardening.sql';
  const sqlPath = path.resolve(__dirname, sqlFile);

  console.log(`[Migration] Starting ${isRollback ? 'rollback' : 'apply'} using ${sqlFile}...`);
  if (!fs.existsSync(sqlPath)) {
    throw new Error(`Migration file not found: ${sqlPath}`);
  }

  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL or MIGRATION_DATABASE_URL is required.');
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await client.query(sql);
    console.log(`[Migration] Successfully completed: ${sqlFile}`);
  } catch (err) {
    console.error(`[Migration] Error executing ${sqlFile}:`, err.message);
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error('[Migration] Failed:', error.message);
  process.exit(1);
});
