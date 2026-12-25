import { describe, expect, it, vi } from 'vitest';
import {
  reconcileRecoveryHighWater,
  type RecoveryReconciliationAuditRecord,
  type RecoveryReconciliationAuditStore,
  type RecoveryReconciliationInput,
} from './deletion-governance-recovery-reconciliation-engine.js';

const high = {
  authorityId: 'authority-a', generation: 8,
  checkpointId: '11111111-1111-4111-8111-111111111111', checkpointHash: 'a'.repeat(64),
};
const witness = { ...high };
function input(overrides: Partial<RecoveryReconciliationInput> = {}): RecoveryReconciliationInput {
  return { authorityId: 'authority-a', highWaterHead: high, witnessHead: witness,
    witnessId: 'witness-a', observedAt: '2026-12-26T00:10:00.000Z', ...overrides };
}
function auditStore() {
  const records: RecoveryReconciliationAuditRecord[] = [];
  const append = vi.fn(async (record: RecoveryReconciliationAuditRecord) => { records.push(record); });
  const store: RecoveryReconciliationAuditStore = { append };
  return { store, records, append };
}

describe('independent recovery reconciliation engine — Stage 215', () => {
  it('reports synchronized heads and durably appends the audit before returning', async () => {
    const audit = auditStore();
    const result = await reconcileRecoveryHighWater(input(), audit.store);
    expect(result).toMatchObject({ status: 'SYNCHRONIZED', auditPersisted: true,
      automaticMutationAllowed: false, replayAllowed: false, deletionAllowed: false, releaseAllowed: false });
    expect(audit.append).toHaveBeenCalledTimes(1);
    expect(audit.records[0]).toMatchObject({ status: 'SYNCHRONIZED', appendOnly: true, authorityId: 'authority-a' });
    expect(result.auditEventId).toBe(audit.records[0].eventId);
    expect(result.auditRecordHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('detects a witness behind the authoritative high-water head', async () => {
    const audit = auditStore();
    const result = await reconcileRecoveryHighWater(input({ witnessHead: { ...witness, generation: 7 } }), audit.store);
    expect(result.status).toBe('WITNESS_BEHIND');
  });

  it('detects a witness ahead of the authoritative high-water head', async () => {
    const audit = auditStore();
    const result = await reconcileRecoveryHighWater(input({ witnessHead: { ...witness, generation: 9 } }), audit.store);
    expect(result.status).toBe('WITNESS_AHEAD');
  });

  it('detects a same-generation fork even when one identity field differs', async () => {
    const audit = auditStore();
    const result = await reconcileRecoveryHighWater(input({ witnessHead: { ...witness, checkpointHash: 'b'.repeat(64) } }), audit.store);
    expect(result).toMatchObject({ status: 'SAME_GENERATION_FORK', detailCodes: ['same_generation_checkpoint_disagreement'] });
  });

  it('detects missing anchor, missing authoritative head and missing witness separately', async () => {
    const audit = auditStore();
    expect((await reconcileRecoveryHighWater(input({ highWaterHead: null, witnessHead: null }), audit.store)).status).toBe('MISSING_ANCHOR');
    expect((await reconcileRecoveryHighWater(input({ highWaterHead: null }), audit.store)).status).toBe('HIGH_WATER_MISSING');
    expect((await reconcileRecoveryHighWater(input({ witnessHead: null }), audit.store)).status).toBe('WITNESS_MISSING');
    expect(audit.records).toHaveLength(3);
  });

  it('rejects authority mismatch and malformed heads without changing either head', async () => {
    const audit = auditStore();
    const mismatch = await reconcileRecoveryHighWater(input({ witnessHead: { ...witness, authorityId: 'authority-b' } }), audit.store);
    expect(mismatch.status).toBe('AUTHORITY_MISMATCH');
    const malformed = await reconcileRecoveryHighWater(input({ highWaterHead: { ...high, generation: 0 } }), audit.store);
    expect(malformed.status).toBe('MALFORMED');
    expect(audit.records).toHaveLength(2);
    expect(mismatch.automaticMutationAllowed).toBe(false);
    expect(malformed.automaticMutationAllowed).toBe(false);
  });

  it('does not return a reconciliation result if the mandatory audit append fails', async () => {
    const append = vi.fn(async () => { throw new Error('audit store unavailable'); });
    await expect(reconcileRecoveryHighWater(input(), { append })).rejects.toThrow('audit store unavailable');
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('does not perform writes to either head or attempt automatic repair', async () => {
    const audit = auditStore();
    const beforeHigh = structuredClone(high);
    const beforeWitness = structuredClone(witness);
    const result = await reconcileRecoveryHighWater(input({ witnessHead: { ...witness, generation: 6 } }), audit.store);
    expect(high).toEqual(beforeHigh);
    expect(witness).toEqual(beforeWitness);
    expect(result).toMatchObject({ automaticMutationAllowed: false, replayAllowed: false,
      deletionAllowed: false, releaseAllowed: false });
    expect(audit.append).toHaveBeenCalledTimes(1);
  });
});