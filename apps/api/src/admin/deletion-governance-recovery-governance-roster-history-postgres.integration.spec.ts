import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import type { RecoveryAnchorTrustEvent } from './deletion-governance-recovery-witness-anchor-trust-registry.js';
import { hashRecoveryGovernanceSignerBundle, signableRecoveryGovernanceSignerBundle,
  type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';
import { RecoveryGovernanceRosterHistoryPostgresReader, hashRecoveryGovernanceRosterTerminalAnchor,
  signableRecoveryGovernanceRosterTerminalAnchor, type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';

const historyUrl = process.env.KARBAN_GOVERNANCE_ROSTER_HISTORY_TEST_DATABASE_URL;
const historyDatabaseName = process.env.KARBAN_GOVERNANCE_ROSTER_HISTORY_TEST_DATABASE_NAME;
const anchorUrl = process.env.KARBAN_GOVERNANCE_ROSTER_ANCHOR_TEST_DATABASE_URL;
const anchorDatabaseName = process.env.KARBAN_GOVERNANCE_ROSTER_ANCHOR_TEST_DATABASE_NAME;
const enabled = Boolean(historyUrl || historyDatabaseName || anchorUrl || anchorDatabaseName);
const ZERO = '0'.repeat(64);
const NOW = '2026-12-26T00:00:00.000Z';
let historyPool: Pool | undefined;
let anchorPool: Pool | undefined;

function fixture() {
  const authority: RecoveryAuthorityContract = { authorityId: `stage231-${randomUUID()}`, contractVersion: 1,
    active: true, minimumWitnesses: 1, allowedWitnessIds: ['integration-witness'],
    allowedSignerKeyIds: ['integration-gov-a', 'integration-gov-b'], createdAt: '2026-12-20T00:00:00.000Z' };
  const root = generateKeyPairSync('ed25519');
  const signers = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
  const rootPublicKeyPem = root.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const bundle: SignedRecoveryGovernanceSignerBundle = { version: 1, authorityId: authority.authorityId,
    epoch: 1, previousBundleHash: ZERO, issuedAt: '2026-12-25T00:00:00.000Z',
    expiresAt: '2026-12-26T00:00:00.000Z', rootKeyId: 'integration-offline-root',
    signers: signers.map((pair, index) => ({ keyId: index === 0 ? 'integration-gov-a' : 'integration-gov-b',
      publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), status: 'ACTIVE',
      validFrom: '2026-12-24T00:00:00.000Z', validUntil: null })), signatureBase64: '' };
  bundle.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(bundle)), root.privateKey).toString('base64');
  const anchor: SignedRecoveryGovernanceRosterTerminalAnchor = { version: 1, authorityId: authority.authorityId,
    epoch: 1, bundleHash: hashRecoveryGovernanceSignerBundle(bundle), previousAnchorHash: ZERO,
    rootKeyId: 'integration-offline-root', issuedAt: NOW, signatureBase64: '' };
  anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)), root.privateKey).toString('base64');
  return { authority, rootPublicKeyPem, rootPrivateKey: root.privateKey, bundle, anchor, signers };
}

async function appendFixture(input: ReturnType<typeof fixture>): Promise<void> {
  const bundleHash = hashRecoveryGovernanceSignerBundle(input.bundle);
  await historyPool!.query(`SELECT append_recovery_governance_roster_bundle($1::varchar, $2::bigint,
    $3::varchar, $4::varchar, $5::jsonb, $6::bigint, $7::varchar)`,
    [input.authority.authorityId, input.bundle.epoch, bundleHash, input.bundle.previousBundleHash,
      JSON.stringify(input.bundle), 0, ZERO]);
  await anchorPool!.query(`SELECT append_recovery_governance_roster_terminal_anchor($1::varchar, $2::bigint,
    $3::varchar, $4::varchar, $5::varchar, $6::jsonb, $7::bigint, $8::varchar)`,
    [input.authority.authorityId, input.anchor.epoch, input.anchor.bundleHash, input.anchor.previousAnchorHash,
      hashRecoveryGovernanceRosterTerminalAnchor(input.anchor), JSON.stringify(input.anchor), 0, ZERO]);
}

function reader(input: ReturnType<typeof fixture>, history = historyPool!, anchor = anchorPool!) {
  return new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool: history, independentAnchorPool: anchor,
    authority: input.authority, pinnedRootKeyId: 'integration-offline-root', pinnedRootPublicKeyPem: input.rootPublicKeyPem,
    expectedTerminalAnchor: input.anchor, now: NOW });
}

describe.skipIf(!enabled)('durable governance roster history PostgreSQL integration — Stage 231', () => {
  beforeAll(async () => {
    if (!historyUrl || !historyDatabaseName || !anchorUrl || !anchorDatabaseName)
      throw new Error('Set both governance roster history and independent anchor test URLs and database names together.');
    if (![historyDatabaseName, anchorDatabaseName].every((name) => /^[a-z0-9_]+_test$/i.test(name)))
      throw new Error('Refusing Stage 231 integration test: both database names must end with _test.');
    historyPool = new Pool({ connectionString: historyUrl, max: 8, connectionTimeoutMillis: 5000 });
    anchorPool = new Pool({ connectionString: anchorUrl, max: 8, connectionTimeoutMillis: 5000 });
    const [historyIdentity, anchorIdentity] = await Promise.all([
      historyPool.query<{ database_name: string; server_address: string; server_port: number; in_recovery: boolean }>(
        'SELECT current_database() AS database_name, inet_server_addr()::text AS server_address, inet_server_port() AS server_port, pg_is_in_recovery() AS in_recovery'),
      anchorPool.query<{ database_name: string; server_address: string; server_port: number; in_recovery: boolean }>(
        'SELECT current_database() AS database_name, inet_server_addr()::text AS server_address, inet_server_port() AS server_port, pg_is_in_recovery() AS in_recovery'),
    ]);
    const h = historyIdentity.rows[0]; const a = anchorIdentity.rows[0];
    if (!h || !a || h.database_name !== historyDatabaseName || a.database_name !== anchorDatabaseName
      || h.in_recovery || a.in_recovery || `${h.server_address}:${h.server_port}` === `${a.server_address}:${a.server_port}`)
      throw new Error('Refusing Stage 231 integration test: database identity, primary role or endpoint separation mismatch.');
    const migration = readFileSync(new URL('../../../../database/recovery-anchor-store/migrations/0004_governance_roster_history.sql', import.meta.url), 'utf8');
    for (const pool of [historyPool, anchorPool]) {
      const installed = await pool.query<{ exists: boolean }>(`SELECT to_regclass('public.recovery_governance_roster_bundles') IS NOT NULL AS exists`);
      if (installed.rows[0]?.exists) throw new Error('Refusing Stage 231 integration test: migration 0004 already exists; use fresh dedicated test databases.');
      await pool.query(migration);
    }
  }, 30_000);
  afterAll(async () => { await Promise.all([historyPool?.end(), anchorPool?.end()]); });

  it('applies migration 0004 to both isolated stores and reads the signed roster after pool recreation', async () => {
    const input = fixture(); await appendFixture(input);
    await Promise.all([historyPool!.end(), anchorPool!.end()]);
    historyPool = new Pool({ connectionString: historyUrl!, max: 2, connectionTimeoutMillis: 5000 });
    anchorPool = new Pool({ connectionString: anchorUrl!, max: 2, connectionTimeoutMillis: 5000 });
    const result = await reader(input).loadVerifiedRosterHistory();
    expect(result.status).toBe('VERIFIED');
    expect(result.verifiedRosterEpochs).toBe(1);
    const event = { version: 2, governanceBundleEpoch: 1, governanceBundleHash: hashRecoveryGovernanceSignerBundle(input.bundle),
      occurredAt: '2026-12-25T12:00:00.000Z' } as RecoveryAnchorTrustEvent;
    expect(result.resolveSignersForEvent(event)?.map((signer) => signer.keyId))
      .toEqual(['integration-gov-a', 'integration-gov-b']);
  });

  it('enforces exact replay, CAS continuity and append-only rows in both stores', async () => {
    const input = fixture(); await appendFixture(input);
    const bundleHash = hashRecoveryGovernanceSignerBundle(input.bundle);
    const bundleReplay = await historyPool!.query<{ outcome: string }>(`SELECT append_recovery_governance_roster_bundle(
      $1::varchar, $2::bigint, $3::varchar, $4::varchar, $5::jsonb, $6::bigint, $7::varchar) AS outcome`,
      [input.authority.authorityId, 1, bundleHash, ZERO, JSON.stringify(input.bundle), 0, ZERO]);
    expect(bundleReplay.rows[0]?.outcome).toBe('IDEMPOTENT_REPLAY');
    const anchorReplay = await anchorPool!.query<{ outcome: string }>(`SELECT append_recovery_governance_roster_terminal_anchor(
      $1::varchar, $2::bigint, $3::varchar, $4::varchar, $5::varchar, $6::jsonb, $7::bigint, $8::varchar) AS outcome`,
      [input.authority.authorityId, 1, input.anchor.bundleHash, ZERO, hashRecoveryGovernanceRosterTerminalAnchor(input.anchor),
        JSON.stringify(input.anchor), 0, ZERO]);
    expect(anchorReplay.rows[0]?.outcome).toBe('IDEMPOTENT_REPLAY');
    const fork = { ...input.bundle, epoch: 2, previousBundleHash: 'f'.repeat(64) };
    await expect(historyPool!.query(`SELECT append_recovery_governance_roster_bundle($1::varchar, 2,
      $2::varchar, $3::varchar, $4::jsonb, 1, $5::varchar)`,
      [input.authority.authorityId, hashRecoveryGovernanceSignerBundle(fork), fork.previousBundleHash,
        JSON.stringify(fork), bundleHash])).rejects.toThrow(/CAS or chain continuity failed/);
    await expect(historyPool!.query('UPDATE recovery_governance_roster_bundles SET bundle_hash = $2 WHERE authority_id = $1',
      [input.authority.authorityId, 'f'.repeat(64)])).rejects.toThrow(/append-only/);
    await expect(anchorPool!.query('DELETE FROM recovery_governance_roster_terminal_anchors WHERE authority_id = $1',
      [input.authority.authorityId])).rejects.toThrow(/append-only/);
  });

  it('rejects a terminal anchor rollback and refuses a shared PostgreSQL endpoint', async () => {
    const input = fixture(); await appendFixture(input);
    const stale: SignedRecoveryGovernanceRosterTerminalAnchor = { ...input.anchor, bundleHash: 'e'.repeat(64), signatureBase64: '' };
    // A correctly signed but stale anchor is still rejected because it does not match the independently persisted head.
    stale.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(stale)), input.rootPrivateKey).toString('base64');
    const staleReader = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool: historyPool!, independentAnchorPool: anchorPool!,
      authority: input.authority, pinnedRootKeyId: 'integration-offline-root',
      pinnedRootPublicKeyPem: input.rootPublicKeyPem, expectedTerminalAnchor: stale, now: NOW });
    await expect(staleReader.loadVerifiedRosterHistory()).rejects.toThrow();
    await expect(reader(input, historyPool!, historyPool!).loadVerifiedRosterHistory())
      .rejects.toThrow('roster_history_and_terminal_anchor_endpoints_must_differ');
  });
});
