import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  AuthUserSchema,
  SCAN_IDEMPOTENCY_HEADER,
  SEARCH_PROFILE_OWNER_HEADER,
  SearchProfileResponseSchema,
  StartScanResponseSchema,
} from '@job-scout/shared';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';

import { AppModule } from '../../../apps/api/src/app.module';
import { DatabaseService } from '../../../apps/api/src/database/database.service';
import { noStoreScanResponse } from '../../../apps/api/src/scan-jobs/scan-jobs.controller';
import { ScanJobsService } from '../../../apps/api/src/scan-jobs/scan-jobs.service';
import { finishScanClaim, nextScanStep } from '../../../apps/api/src/scan-jobs/scan-queue';
import { runScanPass } from '../../../apps/api/src/scan-jobs/scan-worker';
import { ATTEMPT_TIMEOUT_MS } from '../../../apps/api/src/scan-jobs/scan-worker-policy';

const origin = 'http://127.0.0.1:3100';
const criteria = {
  role: 'Backend',
  requiredTechnologies: ['Java'],
  excludedKeywords: ['Part time'],
};
const users: string[] = [];
const sources: string[] = [];
let app: INestApplication;
let pool: Pool;
let base: string;

type Session = { id: string; cookie: string };

beforeAll(async () => {
  vi.stubEnv('AUTH_ALLOWED_ORIGIN', origin);
  vi.stubEnv('NODE_ENV', 'test');
  app = await NestFactory.create(AppModule, { logger: false });
  app.use('/scan-jobs', noStoreScanResponse);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  pool = app.get(DatabaseService).pool;
  const [rows] = await pool.execute<(RowDataPacket & { pending: number; enabled: number })[]>(
    `SELECT EXISTS(SELECT 1 FROM scan_tasks WHERE status IN ('queued', 'running')) AS pending,
       EXISTS(SELECT 1 FROM sources WHERE code IN ('dou', 'djinni') AND enabled = TRUE) AS enabled`,
  );
  if (!rows[0] || rows[0].pending || rows[0].enabled) {
    throw new Error(
      'Scan worker tests require a dedicated database with an empty queue and disabled sources',
    );
  }
});

afterEach(async () => {
  for (const id of users.splice(0)) {
    await pool.execute('DELETE FROM scan_jobs WHERE user_id = ?', [id]);
    await pool.execute('DELETE FROM search_profiles WHERE user_id = ?', [id]);
    await pool.execute('DELETE FROM users WHERE id = ?', [id]);
  }
  for (const code of sources.splice(0)) {
    await pool.execute(
      'DELETE v FROM vacancies v JOIN sources s ON s.id = v.source_id WHERE s.code = ?',
      [code],
    );
    await pool.execute('DELETE FROM sources WHERE code = ?', [code]);
  }
});

afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

test('enforces session, browser origin, expected owner and an owned saved profile', async () => {
  const owner = await register();
  const other = await register();
  const profile = await saveProfile(owner);
  const input = { searchProfileId: profile.id };
  expect((await requestScan(undefined, input)).status).toBe(401);
  expect((await requestScan(other, input)).status).toBe(404);
  expect(
    (await requestScan(other, input, { [SEARCH_PROFILE_OWNER_HEADER]: owner.id })).status,
  ).toBe(409);
  expect((await requestScan(owner, input, { Origin: 'https://other.example.test' })).status).toBe(
    403,
  );
  expect((await requestScan(owner, input, { Origin: '' })).status).toBe(403);
  expect((await requestScan(owner, input, { 'Content-Type': 'text/plain' })).status).toBe(415);
  expect((await requestScan(owner, input, { [SCAN_IDEMPOTENCY_HEADER]: '' })).status).toBe(400);
  expect(
    (
      await requestScan(owner, input, {
        [SCAN_IDEMPOTENCY_HEADER]: '00000000-0000-6000-8000-000000000000',
      })
    ).status,
  ).toBe(400);
  expect((await requestScan(owner, { ...input, snapshot: criteria })).status).toBe(400);
  expect((await requestScan(owner, { ...input, searchProfileId: 1 })).status).toBe(400);
  const malformed = await fetch(`${base}/scan-jobs`, {
    method: 'POST',
    headers: { ...sessionHeaders(owner), [SCAN_IDEMPOTENCY_HEADER]: randomUUID() },
    body: '{',
  });
  expect(malformed.status).toBe(400);
  expect(malformed.headers.get('cache-control')).toBe('no-store');
  const unavailable = await requestScan(owner, input);
  expect(unavailable.status).toBe(409);
  expect(unavailable.headers.get('cache-control')).toBe('no-store');
  await expect(unavailable.json()).resolves.toMatchObject({ message: 'scan_sources_unavailable' });
  expect(await jobs(owner.id)).toEqual([]);
});

test('serializes competing submissions, keeps one immutable snapshot and limits only new owner jobs', async () => {
  const owner = await register();
  const other = await register();
  const firstSource = await createSource();
  const secondSource = await createSource();
  const disabledSource = await createSource(false);
  const profile = await saveProfile(owner, [
    secondSource,
    firstSource,
    firstSource,
    disabledSource,
    'unknown',
  ]);
  const otherProfile = await saveProfile(other, [firstSource]);
  const input = { searchProfileId: profile.id };
  const keyHeader = { [SCAN_IDEMPOTENCY_HEADER]: randomUUID() };
  const [first, second] = await Promise.all([
    requestScan(owner, input, keyHeader),
    requestScan(owner, input, keyHeader),
  ]);
  expect([first.status, second.status].sort()).toEqual([200, 201]);
  const job = await readJob(first);
  expect(await readJob(second)).toEqual(job);
  const recent = await requestScan(owner, input);
  expect(recent.status).toBe(429);
  expect(recent.headers.get('retry-after')).toBe('1');
  expect((await requestScan(other, { searchProfileId: otherProfile.id }, keyHeader)).status).toBe(
    201,
  );
  expect((await requestScan(owner, { searchProfileId: otherProfile.id }, keyHeader)).status).toBe(
    409,
  );
  await pool.execute(
    'UPDATE search_profiles SET role = ?, archived_at = UTC_TIMESTAMP(3) WHERE id = ?',
    ['Changed', profile.id],
  );
  await pool.execute('UPDATE sources SET enabled = FALSE WHERE code IN (?, ?)', [
    firstSource,
    secondSource,
  ]);
  const replay = await requestScan(owner, input, keyHeader);
  expect(replay.status).toBe(200);
  expect(await readJob(replay)).toEqual(job);
  expect((await requestScan(owner, input)).status).toBe(404);

  const rows = await jobs(owner.id);
  expect(rows).toHaveLength(1);
  const snapshot = rows[0]?.profile_snapshot;
  expect(typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot).toEqual({
    version: 1,
    criteria,
    sources: [firstSource, secondSource],
    globalExclusions: { excludedCompanies: [] },
  });
  expect((await tasks(job.id)).map(({ code, status }) => ({ code, status }))).toEqual([
    { code: firstSource, status: 'queued' },
    { code: secondSource, status: 'queued' },
  ]);
});

test('rolls back both job and tasks before a retry when the transaction fails', async () => {
  const owner = await register();
  const profile = await saveProfile(owner, [await createSource()]);
  const service = app.get(ScanJobsService);
  const start = service.start.bind(service);
  let rolledBackJobId = '';
  const failure = vi.spyOn(service, 'start').mockImplementationOnce(async (...args) => {
    const result = await start(...args);
    rolledBackJobId = result.job.id;
    throw new Error('Failure before scan transaction commit');
  });
  try {
    const input = { searchProfileId: profile.id };
    const keyHeader = { [SCAN_IDEMPOTENCY_HEADER]: randomUUID() };
    expect((await requestScan(owner, input, keyHeader)).status).toBe(500);
    expect(rolledBackJobId).not.toBe('');
    expect(await jobs(owner.id)).toEqual([]);
    expect(await tasks(rolledBackJobId)).toEqual([]);
    expect((await requestScan(owner, input, keyHeader)).status).toBe(201);
  } finally {
    failure.mockRestore();
  }
});

test('skips overlapping passes and atomically aggregates distinct sightings and a partial failure', async () => {
  const owner = await register();
  const first = await createSource();
  const second = await createSource();
  const job = await createJob(owner, [first, second]);
  const entered = deferredSignal();
  const continueFirst = deferredSignal();
  const order: string[] = [];
  const running = runScanPass(pool, async (task) => {
    order.push(task.sourceCode);
    expect(task.snapshot.criteria).toEqual(criteria);
    if (task.sourceCode === first) {
      entered.resolve();
      await continueFirst.promise;
      await insertSighting(task.taskId, task.sourceCode, true, true);
      await insertSighting(task.taskId, task.sourceCode, false, false);
      return 'completed';
    }
    await insertSighting(task.taskId, task.sourceCode, true, false);
    return 'failed';
  });
  try {
    await Promise.race([entered.promise, running]);
    const ongoing = await jobs(owner.id);
    expect(ongoing[0]).toMatchObject({ status: 'running', finished_at: null });
    expect(ongoing[0]?.started_at).toBeInstanceOf(Date);
    expect((await tasks(job.id)).map(({ status }) => status)).toEqual(['running', 'queued']);
    const overlapping = vi.fn();
    await expect(runScanPass(pool, overlapping)).resolves.toMatchObject({ busy: true, steps: 0 });
    expect(overlapping).not.toHaveBeenCalled();
  } finally {
    continueFirst.resolve();
    await running;
  }
  expect(order).toEqual([first, second]);
  expect(await tasks(job.id)).toMatchObject([
    { status: 'completed', found_count: 2, matched_count: 1, new_count: 1, lease_token: null },
    {
      status: 'failed',
      found_count: 1,
      matched_count: 1,
      new_count: 0,
      lease_token: null,
      error_code: 'source_error',
    },
  ]);
  const terminal = await jobs(owner.id);
  expect(terminal[0]?.status).toBe('partial_failed');
  expect(terminal[0]?.finished_at).toBeInstanceOf(Date);
});

test('backs off and recovers abandoned claims, fences old tokens and finalizes an expired last attempt', async () => {
  const owner = await register();
  const source = await createSource();
  const job = await createJob(owner, [source]);
  const first = await runScanPass(pool, async (claim) => {
    await insertSighting(claim.taskId, claim.sourceCode, true, true);
    return 'retry';
  });
  expect(first).toMatchObject({ steps: 1, failures: [] });
  const [row] = await tasks(job.id);
  expect(row).toMatchObject({
    status: 'queued',
    attempts: 1,
    error_code: 'source_error',
    lease_token: null,
  });
  expect(row?.next_attempt_at.getTime()).toBeGreaterThan(row?.updated_at.getTime());
  expect((await jobs(owner.id))[0]).toMatchObject({ status: 'running', finished_at: null });
  await expect(runScanPass(pool)).resolves.toMatchObject({ steps: 0 });

  const connection = await pool.getConnection();
  try {
    await makeDue(job.id);
    const second = await nextScanStep(connection, 'abandoned-worker');
    if (second?.kind !== 'claimed') throw new Error('Expected to claim the second attempt');
    await expireLease(job.id);
    await expect(
      finishScanClaim(connection, second.claim, { kind: 'completed' }),
    ).resolves.toBeUndefined();
    await expect(runScanPass(pool)).resolves.toMatchObject({ steps: 1, failures: [] });
    expect(await tasks(job.id)).toMatchObject([
      { status: 'queued', attempts: 2, error_code: 'scan_lease_expired' },
    ]);
    await makeDue(job.id);
    const third = await nextScanStep(connection, 'replacement-worker');
    if (third?.kind !== 'claimed') throw new Error('Expected to claim the last attempt');
    expect(third.claim.leaseToken.equals(second.claim.leaseToken)).toBe(false);
    await expect(
      finishScanClaim(connection, second.claim, { kind: 'completed' }),
    ).resolves.toBeUndefined();
    await expireLease(job.id);
    await expect(runScanPass(pool)).resolves.toMatchObject({
      steps: 1,
      failures: ['scan_lease_expired'],
    });
  } finally {
    connection.release();
  }
  expect(await tasks(job.id)).toMatchObject([
    {
      status: 'failed',
      attempts: 3,
      found_count: 1,
      matched_count: 1,
      new_count: 1,
      error_code: 'scan_lease_expired',
      lease_token: null,
      locked_until: null,
      worker_id: null,
    },
  ]);
  expect((await jobs(owner.id))[0]?.status).toBe('failed');
});

test('rechecks lease expiry after waiting for the job lock', async () => {
  const owner = await register();
  const job = await createJob(owner, [await createSource()]);
  const claimant = await pool.getConnection();
  const blocker = await pool.getConnection();
  try {
    const step = await nextScanStep(claimant, 'old-worker');
    if (step?.kind !== 'claimed') throw new Error('Expected a claim');
    await pool.execute(
      'UPDATE scan_tasks SET locked_until = UTC_TIMESTAMP(3) + INTERVAL 500000 MICROSECOND WHERE scan_job_id = ?',
      [job.id],
    );
    await blocker.beginTransaction();
    await blocker.execute('SELECT id FROM scan_jobs WHERE id = ? FOR UPDATE', [job.id]);
    const finishing = finishScanClaim(claimant, step.claim, { kind: 'completed' });
    await blocker.execute('SELECT SLEEP(0.6)');
    await blocker.commit();
    await expect(finishing).resolves.toBeUndefined();
  } finally {
    await blocker.rollback();
    blocker.release();
    claimant.release();
  }
  expect(await tasks(job.id)).toMatchObject([{ status: 'running', attempts: 1 }]);
});

test('defers without consuming an attempt, then expires a queued task even before its next scheduled time', async () => {
  const owner = await register();
  const job = await createJob(owner, [await createSource()]);
  await expect(runScanPass(pool, async () => 'deferred')).resolves.toMatchObject({
    steps: 1,
    failures: [],
  });
  const [deferred] = await tasks(job.id);
  expect(deferred).toMatchObject({ attempts: 0, status: 'queued', lease_token: null });
  expect(deferred?.next_attempt_at.getTime()).toBeGreaterThan(deferred?.updated_at.getTime());
  await pool.execute(
    'UPDATE scan_jobs SET created_at = UTC_TIMESTAMP(3) - INTERVAL 31 MINUTE WHERE id = ?',
    [job.id],
  );
  const handler = vi.fn();
  await expect(runScanPass(pool, handler)).resolves.toMatchObject({ failures: ['scan_expired'] });
  expect(handler).not.toHaveBeenCalled();
  expect(await tasks(job.id)).toMatchObject([
    { status: 'failed', attempts: 0, error_code: 'scan_expired' },
  ]);
});

test('signals a timed-out handler and leaves other tasks for a later pass', async () => {
  const owner = await register();
  const job = await createJob(owner, [await createSource(), await createSource()]);
  const aborted = vi.fn();
  await expect(
    runScanPass(
      pool,
      async (_task, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted();
              resolve('completed');
            },
            { once: true },
          );
        }),
    ),
  ).resolves.toMatchObject({ steps: 1, failures: [] });
  expect(aborted).toHaveBeenCalledOnce();
  expect(await tasks(job.id)).toMatchObject([
    { status: 'queued', attempts: 1, error_code: 'source_timeout' },
    { status: 'queued', attempts: 0 },
  ]);
}, 10_000);

test('fails an enabled source with no handler and skips the handler after a source is disabled', async () => {
  const owner = await register();
  const first = await createSource();
  const second = await createSource();
  const job = await createJob(owner, [first, second]);
  await pool.execute('UPDATE sources SET enabled = FALSE WHERE code = ?', [second]);
  await expect(runScanPass(pool)).resolves.toMatchObject({
    failures: ['source_handler_unavailable', 'source_disabled'],
  });
  expect(await tasks(job.id)).toMatchObject([
    { status: 'failed', error_code: 'source_handler_unavailable' },
    { status: 'failed', error_code: 'source_disabled' },
  ]);
});

test.each(['resolve', 'reject'])(
  'treats a late handler %s as timed out before the timer callback runs',
  async (settlement) => {
    const owner = await register();
    const job = await createJob(owner, [await createSource()]);
    const aborted = vi.fn();
    const clock = vi.spyOn(performance, 'now');
    try {
      await expect(
        runScanPass(pool, async (_task, signal) => {
          signal.addEventListener('abort', aborted, { once: true });
          clock.mockReturnValue(performance.now() + ATTEMPT_TIMEOUT_MS + 1);
          if (settlement === 'reject') throw new Error('Late source failure');
          return 'completed';
        }),
      ).resolves.toMatchObject({ steps: 1, failures: [] });
    } finally {
      clock.mockRestore();
    }
    expect(aborted).toHaveBeenCalledOnce();
    expect(await tasks(job.id)).toMatchObject([
      { status: 'queued', attempts: 1, error_code: 'source_timeout' },
    ]);
  },
);

async function register(): Promise<Session> {
  const response = await fetch(`${base}/auth/register`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `scan-${randomUUID()}@example.test`,
      password: 'scan-job-test-password',
      fullName: 'Ручной поиск',
    }),
  });
  expect(response.status).toBe(201);
  const { user: raw } = await response.json();
  const { id } = AuthUserSchema.parse(raw);
  users.push(id);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Test session cookie was not created');
  return { id, cookie };
}

async function saveProfile(session: Session, codes?: string[]) {
  const response = await fetch(`${base}/search-profile`, {
    method: 'PUT',
    headers: sessionHeaders(session),
    body: JSON.stringify(criteria),
  });
  expect(response.status).toBe(200);
  const { profile } = SearchProfileResponseSchema.parse(await response.json());
  if (!profile) throw new Error('Test profile was not created');
  if (codes)
    await pool.execute('UPDATE search_profiles SET enabled_sources = ? WHERE id = ?', [
      JSON.stringify(codes),
      profile.id,
    ]);
  return profile;
}

function sessionHeaders(session?: Session) {
  return {
    Origin: origin,
    'Content-Type': 'application/json',
    ...(session && { Cookie: session.cookie, [SEARCH_PROFILE_OWNER_HEADER]: session.id }),
  };
}

function requestScan(
  session: Session | undefined,
  input: object,
  headers?: Record<string, string>,
) {
  return fetch(`${base}/scan-jobs`, {
    method: 'POST',
    headers: { ...sessionHeaders(session), [SCAN_IDEMPOTENCY_HEADER]: randomUUID(), ...headers },
    body: JSON.stringify(input),
  });
}

async function readJob(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store');
  return StartScanResponseSchema.parse(await response.json()).job;
}

async function createJob(session: Session, codes: string[]) {
  const profile = await saveProfile(session, codes);
  const response = await requestScan(session, { searchProfileId: profile.id });
  expect(response.status).toBe(201);
  return readJob(response);
}

async function createSource(enabled = true) {
  const code = `fixture-${randomUUID().slice(0, 20)}`;
  await pool.execute(
    'INSERT INTO sources (code, name, base_url, enabled, min_interval_seconds) VALUES (?, ?, ?, ?, 1)',
    [code, code, 'https://example.test', enabled],
  );
  sources.push(code);
  return code;
}

async function jobs(userId: string) {
  const [rows] = await pool.execute<RowDataPacket[]>('SELECT * FROM scan_jobs WHERE user_id = ?', [
    userId,
  ]);
  return rows;
}

async function tasks(jobId: string) {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT t.*, s.code FROM scan_tasks t JOIN sources s ON t.source_id = s.id WHERE scan_job_id = ? ORDER BY t.id',
    [jobId],
  );
  return rows;
}

function makeDue(jobId: string) {
  return pool.execute(
    'UPDATE scan_tasks SET next_attempt_at = UTC_TIMESTAMP(3) WHERE scan_job_id = ?',
    [jobId],
  );
}

function expireLease(jobId: string) {
  return pool.execute(
    'UPDATE scan_tasks SET locked_until = UTC_TIMESTAMP(3) WHERE scan_job_id = ?',
    [jobId],
  );
}

async function insertSighting(taskId: string, code: string, matches: boolean, isNew: boolean) {
  const url = `https://example.test/${randomUUID()}`;
  const hash = createHash('sha256').update(url).digest();
  await pool.execute(
    `INSERT INTO vacancies (source_id, original_url, normalized_url, url_hash, title, stack, content_hash, first_seen_at, last_seen_at)
     SELECT id, ?, ?, ?, 'Fixture', JSON_ARRAY(), ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) FROM sources WHERE code = ?`,
    [url, url, hash, hash, code],
  );
  await pool.execute(
    `INSERT INTO vacancy_sightings (scan_task_id, vacancy_id, seen_at, source_observed_at, matches_profile, is_new_for_user, is_new_global)
     SELECT ?, id, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), ?, ?, TRUE FROM vacancies WHERE url_hash = ?`,
    [taskId, matches, isNew, hash],
  );
}

function deferredSignal() {
  let resolve = () => {};
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
