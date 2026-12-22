import { describe, expect, it } from 'vitest';
import { users, userRoles, refreshSessions, jobs, applications } from './schema.js';

describe('database schema', () => {
  it('declares core marketplace tables', () => {
    expect(users).toBeDefined();
    expect(userRoles).toBeDefined();
    expect(refreshSessions).toBeDefined();
    expect(jobs).toBeDefined();
    expect(applications).toBeDefined();
  });
});
