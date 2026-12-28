import { describe, expect, test } from 'vitest';

import {
  aggregateScanStatus,
  MAX_ATTEMPTS,
  taskTransition,
} from '../../../../apps/api/src/scan-jobs/scan-worker-policy';

const now = new Date('2026-01-01T12:00:00Z');
const expires = new Date('2026-01-01T12:30:00Z');
const temporary = { kind: 'retry', errorCode: 'source_timeout' } as const;

describe('scan worker policy', () => {
  test('applies exponential backoff and jitter, and stops at the last attempt', () => {
    expect(taskTransition(temporary, 1, now, expires, 0.125)).toEqual({
      status: 'queued',
      attempts: 1,
      nextAttemptAt: new Date(now.getTime() + 5_125),
      errorCode: 'source_timeout',
    });
    expect(taskTransition(temporary, 2, now, expires, 0.125).nextAttemptAt).toEqual(
      new Date(now.getTime() + 10_125),
    );
    expect(taskTransition(temporary, MAX_ATTEMPTS, now, expires)).toEqual({
      status: 'failed',
      attempts: MAX_ATTEMPTS,
      errorCode: 'source_timeout',
    });
  });

  test('compensates a deferred attempt and terminally expires a job at its deadline', () => {
    expect(taskTransition({ kind: 'deferred' }, 1, now, expires)).toEqual({
      status: 'queued',
      attempts: 0,
      nextAttemptAt: new Date(now.getTime() + 5000),
      errorCode: null,
    });
    expect(taskTransition({ kind: 'deferred' }, 2, expires, expires)).toEqual({
      status: 'failed',
      attempts: 2,
      errorCode: 'scan_expired',
    });
    expect(taskTransition(temporary, 1, expires, expires).errorCode).toBe('scan_expired');
    expect(taskTransition({ kind: 'completed' }, 1, expires, expires).status).toBe('completed');
  });

  test('keeps waiting retries in running and aggregates all terminal outcomes', () => {
    expect(aggregateScanStatus(['queued'], false)).toBe('queued');
    expect(aggregateScanStatus(['queued', 'failed'], false)).toBe('queued');
    expect(aggregateScanStatus(['queued'], true)).toBe('running');
    expect(aggregateScanStatus(['running', 'completed'], true)).toBe('running');
    expect(aggregateScanStatus(['completed', 'failed'], true)).toBe('partial_failed');
    expect(aggregateScanStatus(['failed'], true)).toBe('failed');
    expect(aggregateScanStatus(['completed'], true)).toBe('completed');
  });
});
