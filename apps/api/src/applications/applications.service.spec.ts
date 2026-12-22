import { describe, expect, it } from 'vitest';
import { canTransitionApplicationStatus } from './applications.service.js';

describe('application status workflow', () => {
  it('allows forward progress from submitted to review', () => {
    expect(canTransitionApplicationStatus('submitted', 'viewed')).toBe(true);
    expect(canTransitionApplicationStatus('viewed', 'shortlisted')).toBe(true);
    expect(canTransitionApplicationStatus('shortlisted', 'interview')).toBe(true);
    expect(canTransitionApplicationStatus('interview', 'offered')).toBe(true);
    expect(canTransitionApplicationStatus('offered', 'hired')).toBe(true);
  });

  it('rejects backward transitions and changes after terminal states', () => {
    expect(canTransitionApplicationStatus('offered', 'viewed')).toBe(false);
    expect(canTransitionApplicationStatus('hired', 'rejected')).toBe(false);
    expect(canTransitionApplicationStatus('rejected', 'interview')).toBe(false);
    expect(canTransitionApplicationStatus('withdrawn', 'viewed')).toBe(false);
  });

  it('allows candidate withdrawal before a terminal state', () => {
    expect(canTransitionApplicationStatus('submitted', 'withdrawn')).toBe(true);
    expect(canTransitionApplicationStatus('interview', 'withdrawn')).toBe(true);
    expect(canTransitionApplicationStatus('hired', 'withdrawn')).toBe(false);
  });
});
