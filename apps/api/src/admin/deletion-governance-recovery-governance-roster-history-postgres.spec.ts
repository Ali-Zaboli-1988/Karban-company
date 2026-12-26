import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { RecoveryAuthorityContract } from './deletion-governance-recovery-authority-contract.js';
import { hashRecoveryGovernanceSignerBundle, signableRecoveryGovernanceSignerBundle,
  type SignedRecoveryGovernanceSignerBundle } from './deletion-governance-recovery-governance-signer-trust.js';
import { RecoveryGovernanceRosterHistoryPostgresReader, RecoveryGovernanceRosterHistoryPostgresWriter, hashRecoveryGovernanceRosterTerminalAnchor,
  signableRecoveryGovernanceRosterTerminalAnchor, verifyRecoveryGovernanceRosterTerminalAnchor,
  type SignedRecoveryGovernanceRosterTerminalAnchor } from './deletion-governance-recovery-governance-roster-history-postgres.js';

const authority: RecoveryAuthorityContract = { authorityId: 'roster-store-test', contractVersion: 1, active: true,
  minimumWitnesses: 1, allowedWitnessIds: ['witness-a'], allowedSignerKeyIds: ['gov-a', 'gov-b'], createdAt: '2026-12-01T00:00:00.000Z' };
const root = generateKeyPairSync('ed25519');
const signerPairs = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')];
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const rootPublicKeyPem = pem(root);
const now = '2026-12-26T00:00:00.000Z';
function signedBundle(): SignedRecoveryGovernanceSignerBundle {
  const bundle: SignedRecoveryGovernanceSignerBundle = { version: 1, authorityId: authority.authorityId, epoch: 1,
    previousBundleHash: '0'.repeat(64), issuedAt: '2026-12-25T00:00:00.000Z', expiresAt: '2026-12-26T00:00:00.000Z',
    rootKeyId: 'offline-root', signers: signerPairs.map((pair, index) => ({ keyId: `gov-${index ? 'b' : 'a'}`,
      publicKeyPem: pem(pair), status: 'ACTIVE', validFrom: '2026-12-24T00:00:00.000Z', validUntil: null })), signatureBase64: '' };
  bundle.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceSignerBundle(bundle)), root.privateKey).toString('base64');
  return bundle;
}
function signedAnchor(bundle: SignedRecoveryGovernanceSignerBundle): SignedRecoveryGovernanceRosterTerminalAnchor {
  const anchor: SignedRecoveryGovernanceRosterTerminalAnchor = { version: 1, authorityId: authority.authorityId,
    epoch: bundle.epoch, bundleHash: hashRecoveryGovernanceSignerBundle(bundle), previousAnchorHash: '0'.repeat(64),
    rootKeyId: 'offline-root', issuedAt: now, signatureBase64: '' };
  anchor.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(anchor)), root.privateKey).toString('base64');
  return anchor;
}
function mockPool(which: 'history' | 'anchor', bundle: SignedRecoveryGovernanceSignerBundle,
  anchor: SignedRecoveryGovernanceRosterTerminalAnchor) {
  const anchorHash = hashRecoveryGovernanceRosterTerminalAnchor(anchor);
  const queries: string[] = []; const release = vi.fn();
  const client = { query: vi.fn(async (sql: string) => {
    queries.push(sql);
    if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
    if (sql.includes('inet_server_addr')) return { rows: [{ server_address: which === 'history' ? '10.0.0.1' : '10.0.0.2', server_port: 5432,
      database_name: which === 'history' ? 'roster_history' : 'roster_anchor' }] };
    if (sql.includes('FROM recovery_governance_roster_bundles')) return { rows: [{ authority_id: authority.authorityId,
      epoch: '1', bundle_hash: hashRecoveryGovernanceSignerBundle(bundle), previous_bundle_hash: '0'.repeat(64), bundle_payload: bundle }] };
    if (sql.includes('FROM recovery_governance_roster_heads')) return { rows: [{ epoch: '1', bundle_hash: hashRecoveryGovernanceSignerBundle(bundle) }] };
    if (sql.includes('FROM recovery_governance_roster_terminal_anchors')) return { rows: [{ authority_id: authority.authorityId,
      epoch: '1', bundle_hash: hashRecoveryGovernanceSignerBundle(bundle), previous_anchor_hash: '0'.repeat(64),
      anchor_hash: anchorHash, anchor_payload: anchor }] };
    if (sql.includes('FROM recovery_governance_roster_terminal_anchor_heads')) return { rows: [{ epoch: '1', anchor_hash: anchorHash }] };
    return { rows: [] };
  }), release };
  return { pool: { connect: async () => client } as unknown as Pool, queries, release };
}

describe('durable offline-root-signed governance roster history — Stage 230', () => {
  it('verifies an offline-root-signed terminal anchor and binds it to the authority and epoch', () => {
    const bundle = signedBundle(); const anchor = signedAnchor(bundle);
    expect(verifyRecoveryGovernanceRosterTerminalAnchor({ anchor, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: rootPublicKeyPem, now }).status).toBe('VERIFIED');
    expect(verifyRecoveryGovernanceRosterTerminalAnchor({ anchor: { ...anchor, bundleHash: 'f'.repeat(64) }, authority,
      pinnedRootKeyId: 'offline-root', pinnedRootPublicKeyPem: rootPublicKeyPem, now }).status).toBe('REJECTED');
  });
  it('rejects a terminal anchor signed by a different offline root', () => {
    const anchor = signedAnchor(signedBundle()); const otherRoot = generateKeyPairSync('ed25519');
    expect(verifyRecoveryGovernanceRosterTerminalAnchor({ anchor, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: pem(otherRoot), now }).errors).toContain('roster_terminal_anchor_signature_invalid');
  });
  it('loads the complete roster and independently anchored head from distinct read-only primaries', async () => {
    const bundle = signedBundle(); const anchor = signedAnchor(bundle);
    const history = mockPool('history', bundle, anchor); const independent = mockPool('anchor', bundle, anchor);
    const reader = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool: history.pool,
      independentAnchorPool: independent.pool, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: rootPublicKeyPem, expectedTerminalAnchor: anchor, now });
    const result = await reader.loadVerifiedRosterHistory();
    expect(result.status).toBe('VERIFIED'); expect(result.verifiedRosterEpochs).toBe(1);
    const resolved = result.resolveSignersForEvent({ version: 2, governanceBundleEpoch: 1,
      governanceBundleHash: hashRecoveryGovernanceSignerBundle(bundle), occurredAt: '2026-12-25T12:00:00.000Z' } as never);
    expect(resolved?.map((item) => item.keyId)).toEqual(['gov-a', 'gov-b']);
    expect(history.queries).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(independent.queries).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(history.queries).toContain('COMMIT'); expect(independent.queries).toContain('COMMIT');
    expect(history.release).toHaveBeenCalledWith(false); expect(independent.release).toHaveBeenCalledWith(false);
  });
  it('rejects same-endpoint history and terminal-anchor configuration', async () => {
    const bundle = signedBundle(); const anchor = signedAnchor(bundle);
    const history = mockPool('history', bundle, anchor);
    const reader = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool: history.pool,
      independentAnchorPool: history.pool, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: rootPublicKeyPem, expectedTerminalAnchor: anchor, now });
    await expect(reader.loadVerifiedRosterHistory()).rejects.toThrow('endpoints_must_differ');
  });
  it('persists a verified bundle chain and its root-signed terminal anchor to distinct durable stores', async () => {
    const bundle = signedBundle(); const anchor = signedAnchor(bundle);
    const calls: Record<string, string[]> = { history: [], anchor: [] };
    const releases = { history: vi.fn(), anchor: vi.fn() };
    const poolFor = (which: 'history' | 'anchor') => ({ connect: async () => ({
      query: vi.fn(async (sql: string) => {
        calls[which].push(sql);
        if (sql.includes('inet_server_addr')) return { rows: [{ server_address: which === 'history' ? '10.0.0.1' : '10.0.0.2',
          server_port: 5432, database_name: which }] };
        if (sql.includes('current_setting')) return { rows: [{ synchronous_commit: 'remote_apply', archive_mode: 'on',
          archive_command: 'archive-wal', wal_level: 'replica', synchronous_standby_names: 'FIRST 1 (standby)' }] };
        if (sql.includes('pg_stat_replication')) return { rows: [{ state: 'streaming', sync_state: 'sync' }] };
        if (sql.includes('pg_is_in_recovery')) return { rows: [{ in_recovery: false }] };
        if (sql.includes('FROM recovery_governance_roster_bundles')) return { rows: [] };
        if (sql.includes('FROM recovery_governance_roster_heads')) return { rows: [] };
        if (sql.includes('FROM recovery_governance_roster_terminal_anchors')) return { rows: [] };
        if (sql.includes('FROM recovery_governance_roster_terminal_anchor_heads')) return { rows: [] };
        return { rows: [] };
      }), release: releases[which],
    }) });
    const writer = new RecoveryGovernanceRosterHistoryPostgresWriter({ historyPool: poolFor('history') as unknown as Pool,
      independentAnchorPool: poolFor('anchor') as unknown as Pool, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: rootPublicKeyPem, now });
    await expect(writer.persist({ rosterHistory: [{ bundle }], terminalAnchor: anchor,
      expectedPreviousBundleEpoch: 0, expectedPreviousBundleHash: '0'.repeat(64),
      expectedPreviousAnchorEpoch: 0, expectedPreviousAnchorHash: '0'.repeat(64) })).resolves.toBe('ADVANCED');
    expect(calls.history.some((sql) => sql.includes('append_recovery_governance_roster_bundle'))).toBe(true);
    expect(calls.anchor.some((sql) => sql.includes('append_recovery_governance_roster_terminal_anchor'))).toBe(true);
    expect(calls.history).toContain('COMMIT'); expect(calls.anchor).toContain('COMMIT');
    expect(releases.history).toHaveBeenCalledWith(false); expect(releases.anchor).toHaveBeenCalledWith(false);
  });
  it('rejects persisted roster or terminal anchor rollback against the externally supplied signed anchor', async () => {
    const bundle = signedBundle(); const anchor = signedAnchor(bundle);
    const history = mockPool('history', bundle, anchor); const independent = mockPool('anchor', bundle, anchor);
    const stale: SignedRecoveryGovernanceRosterTerminalAnchor = { ...anchor, bundleHash: 'e'.repeat(64), signatureBase64: '' };
    stale.signatureBase64 = sign(null, Buffer.from(signableRecoveryGovernanceRosterTerminalAnchor(stale)), root.privateKey).toString('base64');
    const reader = new RecoveryGovernanceRosterHistoryPostgresReader({ historyPool: history.pool,
      independentAnchorPool: independent.pool, authority, pinnedRootKeyId: 'offline-root',
      pinnedRootPublicKeyPem: rootPublicKeyPem, expectedTerminalAnchor: stale, now });
    await expect(reader.loadVerifiedRosterHistory()).rejects.toThrow('independent_roster_terminal_anchor_mismatch');
  });
});
