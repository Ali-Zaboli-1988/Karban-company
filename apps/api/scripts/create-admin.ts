import { resolve } from 'node:path';
import { Pool } from 'pg';
import * as argon2 from 'argon2';

process.loadEnvFile?.(resolve(process.cwd(), '../../.env'));
const email = process.env.KARBAN_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.KARBAN_ADMIN_PASSWORD;
if (!email || !password || password.length < 16) {
  throw new Error('Set KARBAN_ADMIN_EMAIL and a KARBAN_ADMIN_PASSWORD of at least 16 characters in the protected environment.');
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, application_name: 'karban-admin-bootstrap' });

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT id FROM users WHERE email = $1 LIMIT 1', [email]);
    if (existing.rowCount) throw new Error('This email already exists. No account was changed.');
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
    });
    const created = await client.query(
      "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, $2, 'admin', 'active', now()) RETURNING id",
      [email, passwordHash],
    );
    await client.query("INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')", [created.rows[0].id]);
    await client.query('COMMIT');
    console.log('Admin account created. Password was not displayed or logged.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

main().catch((error: unknown) => {
  console.error('Admin bootstrap failed:', error);
  process.exitCode = 1;
}).finally(async () => {
  await pool.end();
});
