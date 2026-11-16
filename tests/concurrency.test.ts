import { describe, expect, it } from 'vitest';
import {
  normalizeRunConcurrency,
  resolveWorkflowDefaultConcurrency,
  WORKFLOW_DEFAULT_CONCURRENCY_FLOOR,
  WORKFLOW_DEFAULT_CONCURRENCY_MAX,
} from '../src/core/concurrency.js';

describe('workflow default concurrency', () => {
  it('reserves two cores and clamps to [4, 16]', () => {
    expect(resolveWorkflowDefaultConcurrency(() => 8)).toBe(6);
    expect(resolveWorkflowDefaultConcurrency(() => 4)).toBe(4);
    expect(resolveWorkflowDefaultConcurrency(() => 32)).toBe(16);
    expect(resolveWorkflowDefaultConcurrency(() => 2)).toBe(WORKFLOW_DEFAULT_CONCURRENCY_FLOOR);
    expect(resolveWorkflowDefaultConcurrency(() => 64)).toBe(WORKFLOW_DEFAULT_CONCURRENCY_MAX);
  });

  it('falls back to the floor when the probe is not finite', () => {
    expect(resolveWorkflowDefaultConcurrency(() => Number.NaN)).toBe(WORKFLOW_DEFAULT_CONCURRENCY_FLOOR);
  });
});

describe('normalizeRunConcurrency', () => {
  it('keeps undefined as "use the caller default"', () => {
    expect(normalizeRunConcurrency(undefined, 6)).toBeUndefined();
  });

  it('turns null into the default', () => {
    expect(normalizeRunConcurrency(null, 6)).toBe(6);
  });

  it('floors numbers to at least one and has no upper bound', () => {
    expect(normalizeRunConcurrency(3.9, 6)).toBe(3);
    expect(normalizeRunConcurrency(0, 6)).toBe(1);
    expect(normalizeRunConcurrency(-4, 6)).toBe(1);
    expect(normalizeRunConcurrency(64, 6)).toBe(64);
  });
});
