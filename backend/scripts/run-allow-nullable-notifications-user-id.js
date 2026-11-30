require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const fs = require('fs');
const path = require('path');
const db = require('../src/infrastructure/database/db.client');

async function run() {
  const sqlPath = path.join(__dirname, '20261129_allow_nullable_notifications_user_id.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  console.log('Running migration: Allow nullable notifications.user_id...');
  await db.query(sql);

  const { rows } = await db.query(
    `SELECT column_name, is_nullable
     FROM information_schema.columns
     WHERE table_name = 'notifications' AND column_name = 'user_id'`,
  );
  console.log('Verified column:', rows[0]);
  process.exit(0);
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
