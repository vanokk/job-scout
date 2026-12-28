import { randomBytes } from 'node:crypto';
import type { ScanJob } from '@job-scout/shared';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

import { databaseNow } from '../database/database-clock';
import { scanTransaction } from '../database/retry-transaction';
import {
  JOB_LIFETIME_SECONDS,
  LEASE_MS,
  MAX_ATTEMPTS,
  aggregateScanStatus,
  taskTransition,
} from './scan-worker-policy';
import type { AttemptOutcome, ScanErrorCode, ScanTaskStatus } from './scan-worker-policy';

const LOCK_WAIT_SECONDS = 2;

type Candidate = { taskId: string; jobId: string; userId: string };
type CandidateRow = RowDataPacket & Candidate;
type JobRow = RowDataPacket & {
  search_profile_id: string;
  profile_snapshot: unknown;
  started_at: Date | null;
  expires_at: Date;
};
type TaskRow = RowDataPacket & {
  id: string;
  source_id: string;
  status: ScanTaskStatus;
  attempts: number;
  next_attempt_at: Date;
  locked_until: Date | null;
  lease_token: Buffer | null;
};
type LockedTask = { job: JobRow; task: TaskRow; tasks: TaskRow[]; now: Date };

export type ScanClaim = Candidate & {
  sourceId: string;
  sourceCode: string;
  isSourceEnabled: boolean;
  profileSnapshot: unknown;
  leaseToken: Buffer;
};

type TaskChange = { kind: 'changed'; failedWith?: ScanErrorCode };

type QueueStep = TaskChange | { kind: 'claimed'; claim: ScanClaim } | { kind: 'skipped' };

export async function nextScanStep(
  connection: PoolConnection,
  workerId: string,
): Promise<QueueStep | undefined> {
  const candidate = await findCandidate(connection);
  if (!candidate) return;
  const result = await withLockedTask(connection, candidate, async (state) => {
    const { task, job, now } = state;
    if (task.status === 'running' && (!task.locked_until || task.locked_until <= now)) {
      return transitionTask(connection, candidate, state, {
        kind: 'retry',
        errorCode: 'scan_lease_expired',
      });
    }
    if (task.status !== 'queued') return;
    if (job.expires_at <= now || task.attempts >= MAX_ATTEMPTS) {
      return transitionTask(connection, candidate, state, {
        kind: 'failed',
        errorCode: job.expires_at <= now ? 'scan_expired' : 'scan_attempts_exhausted',
      });
    }
    if (task.next_attempt_at > now) return;
    return claimTask(connection, candidate, state, workerId);
  });
  return result ?? { kind: 'skipped' };
}

export async function finishScanClaim(
  connection: PoolConnection,
  claim: ScanClaim,
  outcome: AttemptOutcome,
): Promise<TaskChange | undefined> {
  return withActiveScanClaim(connection, claim, (state) =>
    transitionTask(connection, claim, state, outcome, claim.leaseToken),
  );
}

export function withActiveScanClaim<T>(
  connection: PoolConnection,
  claim: ScanClaim,
  operation: (state: LockedTask) => Promise<T>,
): Promise<T | undefined> {
  return withLockedTask(connection, claim, (state) => {
    const { task, now } = state;
    if (
      task.status === 'running' &&
      task.source_id === claim.sourceId &&
      task.locked_until &&
      task.locked_until > now &&
      task.lease_token?.equals(claim.leaseToken)
    ) {
      return operation(state);
    }
  });
}

async function findCandidate(connection: PoolConnection): Promise<Candidate | undefined> {
  const columns = 't.id AS taskId, j.id AS jobId, j.user_id AS userId';
  const [expired] = await connection.execute<CandidateRow[]>(
    `SELECT ${columns} FROM scan_tasks t JOIN scan_jobs j ON j.id = t.scan_job_id
     WHERE t.status = 'running' AND (t.locked_until IS NULL OR t.locked_until <= UTC_TIMESTAMP(3))
     ORDER BY t.locked_until, t.id LIMIT 1`,
  );
  if (expired[0]) return expired[0];
  const [queued] = await connection.execute<CandidateRow[]>(
    `SELECT ${columns} FROM scan_tasks t JOIN scan_jobs j ON j.id = t.scan_job_id
     WHERE t.status = 'queued' AND (t.next_attempt_at <= UTC_TIMESTAMP(3)
       OR j.created_at <= UTC_TIMESTAMP(3) - INTERVAL ? SECOND)
     ORDER BY t.next_attempt_at, t.id LIMIT 1`,
    [JOB_LIFETIME_SECONDS],
  );
  return queued[0];
}

function withLockedTask<T>(
  connection: PoolConnection,
  { taskId, jobId, userId }: Candidate,
  operation: (state: LockedTask) => Promise<T> | undefined,
): Promise<T | undefined> {
  return scanTransaction(connection, async () => {
    const [owners] = await connection.execute<RowDataPacket[]>(
      `SELECT id FROM users WHERE id = ? LOCK IN SHARE MODE WAIT ${LOCK_WAIT_SECONDS}`,
      [userId],
    );
    if (!owners[0]) return;
    const [jobs] = await connection.execute<JobRow[]>(
      `SELECT search_profile_id, profile_snapshot, started_at, TIMESTAMPADD(SECOND, ?, created_at) AS expires_at
       FROM scan_jobs WHERE id = ? AND user_id = ? FOR UPDATE WAIT ${LOCK_WAIT_SECONDS}`,
      [JOB_LIFETIME_SECONDS, jobId, userId],
    );
    const job = jobs[0];
    if (!job) return;
    const [tasks] = await connection.execute<TaskRow[]>(
      `SELECT id, source_id, status, attempts, next_attempt_at, locked_until, lease_token
       FROM scan_tasks WHERE scan_job_id = ? ORDER BY id FOR UPDATE WAIT ${LOCK_WAIT_SECONDS}`,
      [jobId],
    );
    const task = tasks.find(({ id }) => id === taskId);
    if (!task) return;
    return operation({ task, job, tasks, now: await databaseNow(connection) });
  });
}

async function claimTask(
  connection: PoolConnection,
  candidate: Candidate,
  { task, job, tasks, now }: LockedTask,
  workerId: string,
): Promise<QueueStep> {
  const [sources] = await connection.execute<(RowDataPacket & { code: string; enabled: number })[]>(
    'SELECT code, enabled FROM sources WHERE id = ?',
    [task.source_id],
  );
  const source = sources[0];
  if (!source) throw new Error('Scan source missing');
  const leaseToken = randomBytes(16);
  const lockedUntil = new Date(now.getTime() + LEASE_MS);
  await connection.execute(
    `UPDATE scan_tasks SET status = 'running', attempts = attempts + 1, locked_at = ?,
       locked_until = ?, worker_id = ?, lease_token = ?, started_at = COALESCE(started_at, ?),
       error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?`,
    [now, lockedUntil, workerId, leaseToken, now, now, task.id],
  );
  await updateJob(
    connection,
    candidate.jobId,
    tasks,
    task.id,
    'running',
    job.started_at ?? now,
    now,
  );
  return {
    kind: 'claimed',
    claim: {
      ...candidate,
      leaseToken,
      sourceId: task.source_id,
      sourceCode: source.code,
      isSourceEnabled: Boolean(source.enabled),
      profileSnapshot: job.profile_snapshot,
    },
  };
}

async function transitionTask(
  connection: PoolConnection,
  { jobId }: Candidate,
  { job, task, tasks, now }: LockedTask,
  outcome: AttemptOutcome,
  expectedLease?: Buffer,
): Promise<TaskChange | undefined> {
  const next = taskTransition(outcome, task.attempts, now, job.expires_at);
  const finishedAt = next.status === 'queued' ? null : now;
  const counts = finishedAt ? await countSightings(connection, task.id) : null;
  const [write] = await connection.execute<ResultSetHeader>(
    `UPDATE scan_tasks SET status = ?, attempts = ?, next_attempt_at = ?, locked_at = NULL,
       locked_until = NULL, worker_id = NULL, lease_token = NULL, finished_at = ?, error_code = ?,
       error_message = NULL, found_count = COALESCE(?, found_count), matched_count = COALESCE(?, matched_count),
       new_count = COALESCE(?, new_count), updated_at = ? WHERE id = ?
       AND (? IS NULL OR (status = 'running' AND lease_token = ? AND locked_until > UTC_TIMESTAMP(3)))`,
    [
      next.status,
      next.attempts,
      next.nextAttemptAt ?? task.next_attempt_at,
      finishedAt,
      next.errorCode,
      counts?.found ?? null,
      counts?.matched ?? null,
      counts?.added ?? null,
      now,
      task.id,
      expectedLease ?? null,
      expectedLease ?? null,
    ],
  );
  if (write.affectedRows !== 1) return;
  await updateJob(connection, jobId, tasks, task.id, next.status, job.started_at, now);
  return { kind: 'changed', failedWith: finishedAt ? (next.errorCode ?? undefined) : undefined };
}

async function countSightings(connection: PoolConnection, taskId: string) {
  const [rows] = await connection.execute<
    (RowDataPacket & { found: string; matched: string; added: string })[]
  >(
    `SELECT COUNT(*) AS found, COUNT(CASE WHEN matches_profile THEN 1 END) AS matched,
       COUNT(CASE WHEN matches_profile AND is_new_for_user THEN 1 END) AS added
     FROM vacancy_sightings WHERE scan_task_id = ?`,
    [taskId],
  );
  if (!rows[0]) throw new Error('Scan counters unavailable');
  return rows[0];
}

async function updateJob(
  connection: PoolConnection,
  jobId: string,
  tasks: TaskRow[],
  taskId: string,
  taskStatus: ScanTaskStatus,
  startedAt: Date | null,
  now: Date,
) {
  const statuses = tasks.map(({ id, status }) => (id === taskId ? taskStatus : status));
  const status: ScanJob['status'] = aggregateScanStatus(statuses, startedAt !== null);
  const finishedAt = status === 'queued' || status === 'running' ? null : now;
  await connection.execute(
    'UPDATE scan_jobs SET status = ?, started_at = ?, finished_at = ?, updated_at = ? WHERE id = ?',
    [status, startedAt, finishedAt, now, jobId],
  );
}
