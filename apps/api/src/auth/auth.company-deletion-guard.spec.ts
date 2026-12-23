import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { KarbanDatabase } from '../database/database.module.js';
import { companyMembers } from '../database/schema.js';
import { AuthService } from './auth.service.js';

describe('AuthService company membership deletion guard', () => {
  it('blocks account deletion while a company membership remains and writes no deletion state', async () => {
    const membership = { companyId: 'company-1' };
    let selectedTable: unknown;
    const builder = {
      from(table: unknown) { selectedTable = table; return builder; },
      where() { return builder; },
      for() { return builder; },
      limit: async () => selectedTable === companyMembers ? [membership] : [],
    };
    const select = vi.fn(() => builder);
    const insert = vi.fn(() => {
      throw new Error('Deletion state must not be written while company membership exists.');
    });
    const update = vi.fn(() => {
      throw new Error('Account/session state must not be changed while company membership exists.');
    });
    const tx = { select, insert, update };
    const db = {
      transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
    } as unknown as KarbanDatabase;
    const config = { get: (_key: string, fallback?: string) => fallback } as ConfigService;
    const service = new AuthService(db, {} as JwtService, config, {} as never);
    const proofVerifier = vi.spyOn(
      service as unknown as { verifyAccountDeletionProof: (...args: unknown[]) => Promise<void> },
      'verifyAccountDeletionProof',
    ).mockResolvedValue(undefined);

    await expect(service.requestAccountDeletion('user-1', 'session-1', { password: 'valid-password' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(proofVerifier).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledOnce();
    expect(insert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
