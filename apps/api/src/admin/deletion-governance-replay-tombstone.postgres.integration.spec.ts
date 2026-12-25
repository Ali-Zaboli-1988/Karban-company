import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';

const databaseUrl = process.env.KARBAN_REPLAY_TEST_DATABASE_URL;
const expectedDatabaseName = process.env.KARBAN_REPLAY_TEST_DATABASE_NAME;
const deletionRequestId = process.env.KARBAN_REPLAY_TEST_DELETION_REQUEST_ID;
const enabled = Boolean(databaseUrl || expectedDatabaseName || deletionRequestId);

let pool: Pool | undefined;
let verifiedDatabaseName: string | undefined;

function digest(label: string): string {
  return createHash('sha256').update(`KARBANCO:STAGE204:${label}:${randomBytes(24).toString('hex')}`).digest('hex');
}

function claim(overrides: Partial<{
  reservationId: string;
  approvalId: string;
  approvalHash: string;
  nonceHash: string;
}> = {}) {
  return {
    reservationId: randomUUID(),
    deletionRequestId: deletionRequestId as string,
    approvalId: randomUUID(),
    requestVersion: 1,
    approvalHash: digest('approval'),
    nonceHash: digest('nonce'),
    reservedAt: new Date(),
    ...overrides,
  };
}

async function reserve(input: ReturnType<typeof claim>): Promise<string> {
  const result = await pool!.query<{ reservation_id: string }>(
    `SELECT reserve_deletion_approval_replay_tombstone(
      $1::uuid, $2::uuid, $3::uuid, $4::integer, $5::varchar, $6::varchar, $7::timestamptz
    ) AS reservation_id`,
    [input.reservationId, input.deletionRequestId, input.approvalId,
      input.requestVersion, input.approvalHash, input.nonceHash, input.reservedAt],
  );
  return result.rows[0]!.reservation_id;
}

describe.skipIf(!enabled)('deletion approval replay tombstones PostgreSQL integration — Stage 204', () => {
  beforeAll(async () => {
    if (!databaseUrl || !expectedDatabaseName || !deletionRequestId) {
      throw new Error('Set all KARBAN_REPLAY_TEST_DATABASE_URL, KARBAN_REPLAY_TEST_DATABASE_NAME and KARBAN_REPLAY_TEST_DELETION_REQUEST_ID values together.');
    }
    if (!/^[a-z0-9_]+_test$/i.test(expectedDatabaseName)) {
      throw new Error('Refusing PostgreSQL integration test: database name must end with _test.');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deletionRequestId)) {
      throw new Error('KARBAN_REPLAY_TEST_DELETION_REQUEST_ID must be a UUID.');
    }

    pool = new Pool({ connectionString: databaseUrl, max: 12, connectionTimeoutMillis: 5000 });
    const identity = await pool.query<{ database_name: string; request_exists: boolean }>(
      `SELECT current_database() AS database_name,
        EXISTS (SELECT 1 FROM deletion_requests WHERE id = $1::uuid) AS request_exists`,
      [deletionRequestId],
    );
    verifiedDatabaseName = identity.rows[0]?.database_name;
    if (verifiedDatabaseName !== expectedDatabaseName) {
      throw new Error('Refusing PostgreSQL integration test: connected database does not match the explicitly expected test database name.');
    }
    if (!identity.rows[0]?.request_exists) {
      throw new Error('The supplied test deletion request does not exist; seed it explicitly in the dedicated test database first.');
    }
    const functionCheck = await pool.query<{ function_exists: boolean }>(
      `SELECT to_regprocedure('reserve_deletion_approval_replay_tombstone(uuid,uuid,uuid,integer,character varying,character varying,timestamp with time zone)') IS NOT NULL AS function_exists`,
    );
    if (!functionCheck.rows[0]?.function_exists) {
      throw new Error('Stage 202 tombstone migration is not installed in the dedicated test database.');
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('allows exactly one winner among eight concurrent identical reservation attempts', async () => {
    const input = claim();
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => reserve(input)));
    const fulfilled = attempts.filter((attempt) => attempt.status === 'fulfilled');
    const rejected = attempts.filter((attempt) => attempt.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const attempt of rejected) {
      expect(attempt.status).toBe('rejected');
      if (attempt.status === 'rejected') {
        expect((attempt.reason as { code?: string }).code).toBe('23505');
      }
    }
    const count = await pool!.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM deletion_approval_replay_tombstones
       WHERE deletion_request_id = $1::uuid AND nonce_hash = $2`,
      [input.deletionRequestId, input.nonceHash],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('rejects nonce reuse for the same request even when approval and reservation IDs differ', async () => {
    const first = claim();
    await expect(reserve(first)).resolves.toBe(first.reservationId);
    const replay = claim({
      nonceHash: first.nonceHash,
      approvalHash: digest('different-approval'),
    });
    await expect(reserve(replay)).rejects.toMatchObject({ code: '23505' });
    const count = await pool!.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM deletion_approval_replay_tombstones
       WHERE deletion_request_id = $1::uuid AND nonce_hash = $2`,
      [first.deletionRequestId, first.nonceHash],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('rejects an approval hash reused with a different request nonce identity', async () => {
    const first = claim();
    await expect(reserve(first)).resolves.toBe(first.reservationId);
    const replay = claim({ approvalHash: first.approvalHash });
    await expect(reserve(replay)).rejects.toMatchObject({ code: '23505' });
  });

  it('keeps the inserted tombstone visible after all concurrent clients finish', async () => {
    const input = claim();
    await expect(reserve(input)).resolves.toBe(input.reservationId);
    const result = await pool!.query<{ reservation_id: string }>(
      `SELECT reservation_id FROM deletion_approval_replay_tombstones
       WHERE deletion_request_id = $1::uuid AND nonce_hash = $2`,
      [input.deletionRequestId, input.nonceHash],
    );
    expect(result.rows).toEqual([{ reservation_id: input.reservationId }]);
  });

  it('retains the permanent tombstone after closing and recreating the connection pool', async () => {
    const input = claim();
    await expect(reserve(input)).resolves.toBe(input.reservationId);

    await pool!.end();
    pool = new Pool({ connectionString: databaseUrl, max: 2, connectionTimeoutMillis: 5000 });
    const identity = await pool.query<{ database_name: string }>(
      'SELECT current_database() AS database_name',
    );
    expect(identity.rows[0]?.database_name).toBe(verifiedDatabaseName);

    const result = await pool.query<{ reservation_id: string; approval_hash: string }>(
      `SELECT reservation_id, approval_hash FROM deletion_approval_replay_tombstones
       WHERE deletion_request_id = $1::uuid AND nonce_hash = $2`,
      [input.deletionRequestId, input.nonceHash],
    );
    expect(result.rows).toEqual([{
      reservation_id: input.reservationId,
      approval_hash: input.approvalHash,
    }]);
  });
});