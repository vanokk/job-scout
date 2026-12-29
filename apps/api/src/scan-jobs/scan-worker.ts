import { randomUUID } from 'node:crypto';
import { SearchProfileSnapshotSchema } from '@job-scout/shared';
import type { SearchProfileSnapshot } from '@job-scout/shared';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

import { saveScanResults, VacancyIdentityConflict } from './save-scan-results';
import type { PreparedScanResults } from './save-scan-results';
import { finishScanClaim, nextScanStep } from './scan-queue';
import type { ScanClaim } from './scan-queue';
import { ATTEMPT_TIMEOUT_MS, MAX_STEPS_PER_PASS, PASS_BUDGET_MS } from './scan-worker-policy';
import type { AttemptOutcome, ScanErrorCode } from './scan-worker-policy';

const lockName = "CONCAT('job-scout-scan:', MD5(DATABASE()))";

type ScanTask = Omit<ScanClaim, 'profileSnapshot' | 'isSourceEnabled'> & {
  snapshot: SearchProfileSnapshot;
};

export type ScanTaskHandler = (
  task: ScanTask,
  signal: AbortSignal,
) => Promise<HandlerOutcome | 'completed' | 'deferred' | 'retry' | 'failed'>;

type HandlerOutcome = AttemptOutcome | { kind: 'prepared'; result: PreparedScanResults };

type PassResult = { busy: boolean; steps: number; failures: ScanErrorCode[] };
type LockRow = RowDataPacket & { result: number | null };

export async function runScanPass(pool: Pool, handler?: ScanTaskHandler): Promise<PassResult> {
  const deadline = performance.now() + PASS_BUDGET_MS;
  const connection = await pool.getConnection();
  let canRelease = false;
  try {
    const [acquired] = await connection.query<LockRow[]>(
      `SELECT GET_LOCK(${lockName}, 0) AS result`,
    );
    if (acquired[0]?.result === 0) {
      canRelease = true;
      return { busy: true, steps: 0, failures: [] };
    }
    if (acquired[0]?.result !== 1) throw new Error('Scan pass lock unavailable');
    try {
      return await processQueue(connection, deadline, handler);
    } finally {
      canRelease = await releaseWorkerLock(connection);
    }
  } finally {
    if (canRelease) connection.release();
    else connection.destroy();
  }
}

async function releaseWorkerLock(connection: PoolConnection): Promise<true> {
  const [released] = await connection.query<LockRow[]>(
    `SELECT RELEASE_LOCK(${lockName}) AS result`,
  );
  if (released[0]?.result !== 1) throw new Error('Scan pass lock was lost');
  return true;
}

async function processQueue(
  connection: PoolConnection,
  deadline: number,
  handler?: ScanTaskHandler,
): Promise<PassResult> {
  const workerId = randomUUID();
  const failures: ScanErrorCode[] = [];
  let steps = 0;
  while (steps < MAX_STEPS_PER_PASS && performance.now() + ATTEMPT_TIMEOUT_MS < deadline) {
    const next = await nextScanStep(connection, workerId);
    if (!next) break;
    steps += 1;
    if (next.kind === 'skipped') continue;
    if (next.kind === 'changed') {
      if (next.failedWith) failures.push(next.failedWith);
      continue;
    }

    const hasBudget = performance.now() + ATTEMPT_TIMEOUT_MS < deadline;
    const prepared: HandlerOutcome = hasBudget
      ? await handleClaim(next.claim, handler)
      : { kind: 'deferred' };
    const outcome = await persistOutcome(connection, next.claim, prepared);
    if (!outcome) break;
    const result = await finishScanClaim(connection, next.claim, outcome);
    if (result?.failedWith) failures.push(result.failedWith);
    // Give an aborted handler no more work in this process.
    if (
      !result ||
      !hasBudget ||
      (outcome.kind === 'retry' && outcome.errorCode === 'source_timeout')
    ) {
      break;
    }
  }
  return { busy: false, steps, failures };
}

async function persistOutcome(
  connection: PoolConnection,
  claim: ScanClaim,
  outcome: HandlerOutcome,
): Promise<AttemptOutcome | undefined> {
  if (outcome.kind !== 'prepared') return outcome;
  try {
    if (await saveScanResults(connection, claim, outcome.result)) return { kind: 'completed' };
  } catch (error) {
    return error instanceof VacancyIdentityConflict
      ? { kind: 'failed', errorCode: 'vacancy_identity_conflict' }
      : { kind: 'retry', errorCode: 'source_error' };
  }
}

async function handleClaim(claim: ScanClaim, handler?: ScanTaskHandler): Promise<HandlerOutcome> {
  const snapshot = readSnapshot(claim.profileSnapshot);
  const isFixture = snapshot !== undefined && snapshot.version !== 1;
  if (claim.isSourceEnabled === isFixture) {
    return { kind: 'failed', errorCode: 'source_disabled' };
  }
  if (!handler) return { kind: 'failed', errorCode: 'source_handler_unavailable' };
  if (!snapshot) return { kind: 'failed', errorCode: 'invalid_scan_snapshot' };

  const deadline = performance.now() + ATTEMPT_TIMEOUT_MS;
  const abort = new AbortController();
  const timedOut = { kind: 'retry', errorCode: 'source_timeout' } as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<HandlerOutcome>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), ATTEMPT_TIMEOUT_MS);
  });
  const { taskId, userId, jobId, sourceId, sourceCode, leaseToken } = claim;
  let outcome: HandlerOutcome;
  try {
    const operation = handler(
      { taskId, userId, jobId, sourceId, sourceCode, leaseToken, snapshot },
      abort.signal,
    ).then((value): HandlerOutcome => {
      if (typeof value !== 'string') return value;
      return value === 'retry' || value === 'failed'
        ? { kind: value, errorCode: 'source_error' }
        : { kind: value };
    });
    outcome = await Promise.race([operation, timeout]);
  } catch {
    outcome = { kind: 'retry', errorCode: 'source_error' };
  } finally {
    clearTimeout(timer);
  }

  // Synchronous work can delay the timer until after the handler has settled.
  if (outcome === timedOut || performance.now() >= deadline) {
    abort.abort();
    return timedOut;
  }
  return outcome;
}

function readSnapshot(value: unknown): SearchProfileSnapshot | undefined {
  try {
    const parsed = SearchProfileSnapshotSchema.safeParse(
      typeof value === 'string' ? JSON.parse(value) : value,
    );
    if (parsed.success) return parsed.data;
  } catch {
    // MariaDB returns JSON text; an invalid snapshot remains a terminal task error.
  }
}
