/**
 * Applies only db/trust_data.sql (official-register tables + seeds) to DATABASE_URL.
 * Idempotent: safe to run again. Use on an existing database instead of the full migrate.
 *   npm run db:trust
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const useSsl = process.env.DATABASE_SSL === 'true' ||
    (process.env.DATABASE_SSL !== 'false' && /render\.com|neon\.tech|supabase\.co|sslmode=require/i.test(url));
  const ssl = useSsl ? { rejectUnauthorized: false } : undefined;
  const client = new Client({ connectionString: url, ssl });
  await client.connect();
  try {
    await client.query(fs.readFileSync(path.join(__dirname, 'trust_data.sql'), 'utf8'));
    const { rows } = await client.query('SELECT source_key, row_count, last_fetched_at FROM data_sources ORDER BY source_key');
    console.table(rows);
  } finally {
    await client.end();
  }
})().catch((err) => {
  console.error('trust_data.sql failed:', err.message);
  process.exit(1);
});
