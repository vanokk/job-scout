import type { ScanJob } from '@job-scout/shared';

export const MAX_ATTEMPTS = 3;
export const JOB_LIFETIME_SECONDS = 30 * 60;
export const LEASE_MS = 15_000;
export const ATTEMPT_TIMEOUT_MS = 5_000;
export const PASS_BUDGET_MS = 20_000;
export const PASS_TIMEOUT_MS = 30_000;
export const MAX_STEPS_PER_PASS = 10;
const BACKOFF_MS = 5_000;
const JITTER_MS = 1_000;
const DEFER_MS = 5_000;

export type ScanErrorCode =
  | 'scan_expired'
  | 'scan_attempts_exhausted'
  | 'scan_lease_expired'
  | 'source_timeout'
  | 'source_error'
  | 'source_disabled'
  | 'source_handler_unavailable'
  | 'invalid_scan_snapshot';

export type AttemptOutcome =
  | { kind: 'completed' }
  | { kind: 'deferred' }
  | { kind: 'retry' | 'failed'; errorCode: ScanErrorCode };

export type ScanTaskStatus = 'queued' | 'running' | 'completed' | 'failed';

type TaskTransition = {
  status: Exclude<ScanTaskStatus, 'running'>;
  attempts: number;
  nextAttemptAt?: Date;
  errorCode: ScanErrorCode | null;
};

export function taskTransition(
  outcome: AttemptOutcome,
  attempts: number,
  now: Date,
  expiresAt: Date,
  jitter = Math.random(),
): TaskTransition {
  if (outcome.kind === 'completed') return { status: 'completed', attempts, errorCode: null };
  if (outcome.kind === 'failed')
    return { status: 'failed', attempts, errorCode: outcome.errorCode };
  if (now >= expiresAt) return { status: 'failed', attempts, errorCode: 'scan_expired' };
  if (outcome.kind === 'deferred') {
    return {
      status: 'queued',
      attempts: attempts - 1,
      nextAttemptAt: new Date(now.getTime() + DEFER_MS),
      errorCode: null,
    };
  }
  if (attempts >= MAX_ATTEMPTS) return { status: 'failed', attempts, errorCode: outcome.errorCode };
  const delayMs = BACKOFF_MS * 2 ** (attempts - 1) + Math.floor(jitter * JITTER_MS);
  return {
    status: 'queued',
    attempts,
    nextAttemptAt: new Date(now.getTime() + delayMs),
    errorCode: outcome.errorCode,
  };
}

export function aggregateScanStatus(
  statuses: readonly ScanTaskStatus[],
  hasStarted: boolean,
): ScanJob['status'] {
  if (statuses.some((status) => status === 'queued' || status === 'running')) {
    return hasStarted ? 'running' : 'queued';
  }
  if (statuses.every((status) => status === 'completed')) return 'completed';
  if (statuses.every((status) => status === 'failed')) return 'failed';
  return 'partial_failed';
}
