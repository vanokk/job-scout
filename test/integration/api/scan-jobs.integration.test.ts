import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  AuthUserSchema,
  SCAN_IDEMPOTENCY_HEADER,
  SEARCH_RESULTS_PAGE_SIZE,
  SEARCH_PROFILE_OWNER_HEADER,
  SearchProfileResponseSchema,
  SearchResultsSchema,
  StartScanResponseSchema,
  VacancyTrackingSchema,
} from '@job-scout/shared';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';

import { AppModule } from '../../../apps/api/src/app.module';
import { DatabaseService } from '../../../apps/api/src/database/database.service';
import {
  CACHE_FILE,
  cacheLocation,
  RSS_CACHE_TTL_MS,
} from '../../../apps/api/src/rss/dou-fixture-cache';
import {
  createBothFixturesHandler,
  createLiveRssHandler,
  createDouFixtureHandler,
  createFixtureHandler,
} from '../../../apps/api/src/rss/dou-fixture-handler';
import { parseDjinniFeed, parseDouFeed, sha256 } from '../../../apps/api/src/rss/parse-dou-feed';
import type { DouVacancy } from '../../../apps/api/src/rss/parse-dou-feed';
import {
  acceptFixtureSource,
  releaseFixtureSource,
  reserveFixtureSource,
} from '../../../apps/api/src/rss/source-lease';
import { saveScanResults } from '../../../apps/api/src/scan-jobs/save-scan-results';
import { noStoreScanResponse } from '../../../apps/api/src/scan-jobs/scan-jobs.controller';
import { ScanJobsService } from '../../../apps/api/src/scan-jobs/scan-jobs.service';
import { finishScanClaim, nextScanStep } from '../../../apps/api/src/scan-jobs/scan-queue';
import { runScanPass } from '../../../apps/api/src/scan-jobs/scan-worker';
import { ATTEMPT_TIMEOUT_MS } from '../../../apps/api/src/scan-jobs/scan-worker-policy';
import { SearchResultsService } from '../../../apps/api/src/search-results/search-results.service';

const origin = 'http://127.0.0.1:3100';
const criteria = {
  role: 'Backend',
  requiredTechnologies: ['Java'],
  excludedKeywords: ['Part time'],
};
const users: string[] = [];
const sources: string[] = [];
let cleanFixture: (() => Promise<void>) | undefined;
let app: INestApplication;
let pool: Pool;
let base: string;

type Session = { id: string; cookie: string };

beforeAll(async () => {
  vi.stubEnv('AUTH_ALLOWED_ORIGIN', origin);
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('RSS_SOURCE_MODE', '');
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
    await pool.execute('DELETE FROM user_vacancies WHERE user_id = ?', [id]);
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
  if (cleanFixture) {
    await cleanFixture();
    cleanFixture = undefined;
  }
  process.env.RSS_SOURCE_MODE = '';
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
    expect((await searchResults(owner)).scanHistory).toMatchObject([
      { id: job.id, status: 'running', foundCount: 0, matchedCount: 0, newCount: 0 },
    ]);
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
  expect(await searchResults(owner)).toMatchObject({
    latestScan: {
      id: job.id,
      status: 'partial_failed',
      matchedCount: 2,
      errorCode: 'source_error',
    },
    scanHistory: [
      {
        id: job.id,
        status: 'partial_failed',
        createdAt: terminal[0]?.created_at.toISOString(),
        foundCount: 3,
        matchedCount: 2,
        newCount: 1,
        errorCode: 'source_error',
      },
    ],
  });

  await pool.execute(
    `UPDATE scan_tasks SET error_code = 'internal_test_code', error_message = 'Private details'
     WHERE scan_job_id = ? AND status = 'failed'`,
    [job.id],
  );
  expect(await searchResults(owner)).toMatchObject({
    latestScan: { errorCode: null },
    scanHistory: [{ errorCode: null }],
  });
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

async function saveProfile(session: Session, codes?: string[], savedCriteria = criteria) {
  const response = await fetch(`${base}/search-profile`, {
    method: 'PUT',
    headers: sessionHeaders(session),
    body: JSON.stringify(savedCriteria),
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

async function insertVacancy(code: string, title: string) {
  const url = `https://example.test/${randomUUID()}`;
  const hash = createHash('sha256').update(url).digest();
  await pool.execute(
    `INSERT INTO vacancies (source_id, original_url, normalized_url, url_hash, title, stack, content_hash, first_seen_at, last_seen_at)
     SELECT id, ?, ?, ?, ?, JSON_ARRAY(), ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) FROM sources WHERE code = ?`,
    [url, url, hash, title, hash, code],
  );
  return hash;
}

async function insertSighting(taskId: string, code: string, matches: boolean, isNew: boolean) {
  const hash = await insertVacancy(code, 'Fixture');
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

test('paginates personal vacancies and combines filters before slicing a page', async () => {
  const owner = await register();
  const other = await register();
  const firstSource = await createSource(false);
  const secondSource = await createSource(false);
  const privateSource = await createSource(false);

  async function addResult(userId: string, source: string, title: string, status = 'new') {
    const hash = await insertVacancy(source, title);
    await pool.execute(
      `INSERT INTO user_vacancies (user_id, vacancy_id, status, created_at)
       SELECT ?, id, ?, '2026-01-02 03:04:05.001' FROM vacancies WHERE url_hash = ?`,
      [userId, status, hash],
    );
  }

  await addResult(owner.id, firstSource, 'Old match', 'interesting');
  for (let index = 0; index < SEARCH_RESULTS_PAGE_SIZE; index++) {
    await addResult(owner.id, firstSource, `Vacancy ${index}`);
  }
  await addResult(owner.id, secondSource, 'Other source', 'interesting');
  await addResult(other.id, privateSource, 'Second account only', 'interesting');

  const firstPage = await searchResults(owner);
  expect(firstPage.vacancies).toHaveLength(SEARCH_RESULTS_PAGE_SIZE);
  expect(firstPage.vacancies[0]?.title).toBe('Other source');
  expect(firstPage.hasNextPage).toBe(true);
  expect(firstPage.sources.map(({ code }) => code)).toEqual([firstSource, secondSource].sort());

  const secondPage = await searchResults(owner, '?page=2');
  expect(secondPage.vacancies.map(({ title }) => title)).toEqual(['Vacancy 0', 'Old match']);
  expect(secondPage.hasNextPage).toBe(false);
  expect(await searchResults(owner, '?page=3')).toMatchObject({
    vacancies: [],
    hasNextPage: false,
  });
  const fullPage = await searchResults(owner, '?status=new');
  expect(fullPage.vacancies).toHaveLength(SEARCH_RESULTS_PAGE_SIZE);
  expect(fullPage.hasNextPage).toBe(false);

  const filtered = await searchResults(owner, `?status=interesting&source=${firstSource}`);
  expect(filtered.vacancies).toMatchObject([{ title: 'Old match', status: 'interesting' }]);
  expect(filtered.vacancies).toHaveLength(1);
  expect(filtered.sources).toEqual(firstPage.sources);

  const empty = await searchResults(owner, `?source=${privateSource}`);
  expect(empty).toMatchObject({ vacancies: [], hasNextPage: false, sources: firstPage.sources });
  expect(await searchResults(other, '?status=interesting')).toMatchObject({
    vacancies: [{ title: 'Second account only' }],
    sources: [{ code: privateSource }],
  });
});

test.each(['page=0', 'page=1.5', 'page=9999999999999999999', 'page=1&page=2', 'status=unknown'])(
  'rejects invalid vacancy query %s',
  async (query) => {
    const owner = await register();
    const response = await fetch(`${base}/search-results?${query}`, {
      headers: sessionHeaders(owner),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ message: 'invalid_search_results_query' });
  },
);

test('rejects unauthenticated, foreign and invalid vacancy tracking writes', async () => {
  const owner = await register();
  const other = await register();
  const hash = await addTrackingFixture(owner.id, other.id);
  const [vacancy] = (await searchResults(owner)).vacancies;
  expect(vacancy).toMatchObject({ status: 'new', note: null, appliedAt: null });
  if (!vacancy) throw new Error('Expected personal vacancy');
  const id = vacancy.id;
  const update = { status: 'applied', note: 'Private note' };

  const deniedRequests: {
    session?: Session;
    id: string;
    update: object;
    headers?: Record<string, string>;
    status: number;
  }[] = [
    { session: undefined, id, update, status: 401 },
    { session: other, id, update, status: 404 },
    { session: owner, id: '18446744073709551615', update, status: 404 },
    { session: owner, id: '18446744073709551616', update, status: 400 },
    {
      session: owner,
      id,
      update: { ...update, appliedAt: '2026-01-02T03:04:05.001Z' },
      status: 400,
    },
    { session: owner, id, update: {}, status: 400 },
    { session: owner, id, update, headers: { [SEARCH_PROFILE_OWNER_HEADER]: '' }, status: 409 },
    {
      session: other,
      id,
      update,
      headers: { [SEARCH_PROFILE_OWNER_HEADER]: owner.id },
      status: 409,
    },
    { session: owner, id, update, headers: { Origin: '' }, status: 403 },
    { session: owner, id, update, headers: { Origin: 'https://other.example.test' }, status: 403 },
    { session: owner, id, update, headers: { 'Content-Type': 'text/plain' }, status: 415 },
  ];
  for (const request of deniedRequests) {
    const response = await updateTracking(
      request.session,
      request.id,
      request.update,
      request.headers,
    );
    expect(response.status).toBe(request.status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    if (response.status === 404) {
      expect(await response.json()).toMatchObject({ message: 'vacancy_not_found' });
    }
  }

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT uv.status, uv.note, uv.applied_at
     FROM user_vacancies uv JOIN vacancies v ON v.id = uv.vacancy_id WHERE v.url_hash = ?`,
    [hash],
  );
  expect(rows).toEqual([
    { status: 'new', note: null, applied_at: null },
    { status: 'new', note: null, applied_at: null },
  ]);
});

test('saves concurrent partial updates and keeps the first application time through repeats and other statuses', async () => {
  const owner = await register();
  const other = await register();
  const hash = await addTrackingFixture(owner.id, other.id);
  const [vacancy] = (await searchResults(owner)).vacancies;
  if (!vacancy) throw new Error('Expected personal vacancy');
  const { id } = vacancy;

  const note = '  Контакт установлен.\nПроверить вакансию 🗓️ ';
  const [[before]] = await pool.query<(RowDataPacket & { utc: Date })[]>(
    'SELECT UTC_TIMESTAMP(3) AS utc',
  );
  if (!before) throw new Error('Expected database timestamp');
  const [first, second, noteSave] = await Promise.all([
    saveTracking(owner, id, { status: 'applied' }),
    saveTracking(owner, id, { status: 'applied' }),
    saveTracking(owner, id, { note }),
  ]);
  expect(first).toMatchObject({ id, status: 'applied' });
  expect(first.appliedAt).not.toBeNull();
  expect(second.appliedAt).toBe(first.appliedAt);
  expect(noteSave.note).toBe(note);
  const [[after]] = await pool.query<(RowDataPacket & { utc: Date })[]>(
    'SELECT UTC_TIMESTAMP(3) AS utc',
  );
  if (!after || !first.appliedAt) throw new Error('Expected application timestamp');
  expect(Date.parse(first.appliedAt)).toBeGreaterThanOrEqual(before.utc.getTime());
  expect(Date.parse(first.appliedAt)).toBeLessThanOrEqual(after.utc.getTime());
  const applied = { id, status: 'applied', note, appliedAt: first.appliedAt };
  expect(await searchResults(owner, '?status=applied')).toMatchObject({ vacancies: [applied] });
  expect(await searchResults(owner, '?status=new')).toMatchObject({ vacancies: [] });
  expect(await searchResults(other)).toMatchObject({
    vacancies: [{ status: 'new', note: null, appliedAt: null }],
  });

  for (const status of ['rejected', 'archived', 'new', 'interesting', 'applied', 'applied']) {
    expect(await saveTracking(owner, id, { status })).toEqual({ ...applied, status });
  }
  expect(await saveTracking(owner, id, { note: ' \n' })).toEqual({ ...applied, note: null });
  const [[stored]] = await pool.execute<RowDataPacket[]>(
    `SELECT uv.status, uv.note, uv.applied_at
     FROM user_vacancies uv JOIN vacancies v ON v.id = uv.vacancy_id
     WHERE v.url_hash = ? AND uv.user_id = ?`,
    [hash, owner.id],
  );
  expect(stored).toEqual({ status: 'applied', note: null, applied_at: new Date(first.appliedAt) });
});

test('rolls back tracking writes before returning an error or retrying a lock timeout', async () => {
  const owner = await register();
  await addTrackingFixture(owner.id);
  const [vacancy] = (await searchResults(owner)).vacancies;
  if (!vacancy) throw new Error('Expected personal vacancy');
  const { id } = vacancy;
  const previous = await saveTracking(owner, id, { status: 'interesting', note: 'Previous note' });
  const update = { status: 'applied', note: 'Updated note' };
  const service = app.get(SearchResultsService);
  const updateTrackingInTransaction = service.updateTracking.bind(service);
  const failure = vi.spyOn(service, 'updateTracking').mockImplementationOnce(async (...args) => {
    expect(await updateTrackingInTransaction(...args)).toMatchObject({
      ...update,
      appliedAt: expect.any(String),
    });
    throw new Error('Failure before tracking commit');
  });

  try {
    expect((await updateTracking(owner, id, update)).status).toBe(500);
    expect(await searchResults(owner)).toMatchObject({ vacancies: [previous] });

    failure
      .mockImplementationOnce(async (...args) => {
        await updateTrackingInTransaction(...args);
        throw Object.assign(new Error('Lock wait timeout before tracking commit'), {
          code: 'ER_LOCK_WAIT_TIMEOUT',
        });
      })
      .mockImplementationOnce(async (...args) => {
        const [connection, userId, vacancyId] = args;
        const [[row]] = await connection.execute<RowDataPacket[]>(
          'SELECT status, note, applied_at FROM user_vacancies WHERE id = ? AND user_id = ?',
          [vacancyId, userId],
        );
        expect(row).toEqual({
          status: previous.status,
          note: previous.note,
          applied_at: previous.appliedAt,
        });
        return updateTrackingInTransaction(...args);
      });

    const saved = await saveTracking(owner, id, update);
    expect(failure).toHaveBeenCalledTimes(3);
    expect(saved).toMatchObject({ ...update, appliedAt: expect.any(String) });
    expect(await searchResults(owner)).toMatchObject({ vacancies: [saved] });
  } finally {
    failure.mockRestore();
  }
});

async function addTrackingFixture(...ownerIds: string[]) {
  const hash = await insertVacancy(await createSource(false), 'Shared vacancy');
  for (const userId of ownerIds) {
    await pool.execute(
      'INSERT INTO user_vacancies (user_id, vacancy_id) SELECT ?, id FROM vacancies WHERE url_hash = ?',
      [userId, hash],
    );
  }
  return hash;
}

function updateTracking(
  session: Session | undefined,
  id: string,
  update: object,
  headers?: Record<string, string>,
) {
  return fetch(`${base}/search-results/${id}/tracking`, {
    method: 'PATCH',
    headers: { ...sessionHeaders(session), ...headers },
    body: JSON.stringify(update),
  });
}

async function saveTracking(session: Session, id: string, update: object) {
  const response = await updateTracking(session, id, update);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return VacancyTrackingSchema.parse(await response.json());
}

test('imports three DOU items, shares one cache, and preserves personal match fields across scans', async () => {
  const fixture = await prepareDouFixture();
  const owner = await register();
  const other = await register();
  const job = await startDouJob(owner);
  expect(await searchResults(owner)).toMatchObject({
    latestScan: { status: 'queued' },
    scanHistory: [
      {
        id: job.id,
        status: 'queued',
        foundCount: 0,
        matchedCount: 0,
        newCount: 0,
        errorCode: null,
      },
    ],
  });
  expect(await runScanPass(pool, fixture.handler)).toMatchObject({ steps: 1, failures: [] });
  expect((await tasks(job.id))[0]).toMatchObject({
    status: 'completed',
    found_count: 2,
    matched_count: 1,
    new_count: 1,
  });

  const results = await searchResults(owner);
  expect(results.latestScan).toMatchObject({ id: job.id, status: 'completed', matchedCount: 1 });
  expect(results.vacancies).toMatchObject([
    {
      title: 'Backend — синтетическое совпадение DOU',
      status: 'new',
      company: null,
      source: 'DOU',
    },
  ]);
  expect(await searchResults(other)).toMatchObject({
    latestScan: null,
    scanHistory: [],
    vacancies: [],
  });
  const denied = await fetch(base + '/search-results', {
    headers: { ...sessionHeaders(other), [SEARCH_PROFILE_OWNER_HEADER]: owner.id },
  });
  expect(denied.status).toBe(409);
  expect(denied.headers.get('cache-control')).toBe('no-store');
  const unauthenticated = await fetch(base + '/search-results');
  expect(unauthenticated.status).toBe(401);
  expect(unauthenticated.headers.get('cache-control')).toBe('no-store');

  const [vacancy] = results.vacancies;
  if (!vacancy) throw new Error('Expected the matching DOU vacancy');
  const tracked = await saveTracking(owner, vacancy.id, { status: 'applied', note: 'keep this' });
  if (!tracked.appliedAt) throw new Error('Expected the first application date');
  const firstSeen = await observedAt(job.id);
  const originalFetch = (await fixtureSource()).last_fetched_at;
  const cacheStamp = (await stat(join(fixture.paths.cache, CACHE_FILE))).mtimeMs;
  await writeFile(fixture.paths.source, '<invalid'); // A cache hit must not read the file again.
  await allowNextScan(owner.id);
  const repeat = await startDouJob(owner);
  expect(await runScanPass(pool, createDouFixtureHandler(pool, fixture.paths))).toMatchObject({
    steps: 1,
    failures: [],
  });
  expect((await tasks(repeat.id))[0]).toMatchObject({
    found_count: 2,
    matched_count: 1,
    new_count: 0,
  });
  expect((await searchResults(owner)).scanHistory).toMatchObject([
    { id: repeat.id, status: 'completed', foundCount: 2, matchedCount: 1, newCount: 0 },
    { id: job.id, status: 'completed', foundCount: 2, matchedCount: 1, newCount: 1 },
  ]);
  expect(await observedAt(repeat.id)).toEqual(firstSeen);
  expect((await fixtureSource()).last_fetched_at).toEqual(originalFetch);
  expect((await stat(join(fixture.paths.cache, CACHE_FILE))).mtimeMs).toBe(cacheStamp);
  const [personal] = await pool.execute<RowDataPacket[]>(
    'SELECT status, note, applied_at FROM user_vacancies WHERE user_id = ?',
    [owner.id],
  );
  expect(personal).toEqual([
    { status: 'applied', note: 'keep this', applied_at: new Date(tracked.appliedAt) },
  ]);

  const otherJob = await startDouJob(other);
  expect(await runScanPass(pool, fixture.handler)).toMatchObject({ failures: [] });
  expect((await tasks(otherJob.id))[0]).toMatchObject({ new_count: 1 });
  expect(await searchResults(other)).toMatchObject({
    scanHistory: [{ id: otherJob.id, status: 'completed', newCount: 1 }],
    vacancies: [{ status: 'new' }],
  });
  expect((await fixtureSource()).enabled).toBe(0);

  const cachePath = join(fixture.paths.cache, CACHE_FILE);
  const expiredAt = Date.now() - RSS_CACHE_TTL_MS - 1000;
  await writeFile(
    cachePath,
    JSON.stringify({
      version: 1,
      observedAt: expiredAt,
      fetchedAt: expiredAt,
      body: fixture.body,
    }),
  );
  await pool.query("UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code = 'dou'");
  await allowNextScan(owner.id);
  const failed = await startDouJob(owner);
  expect(await runScanPass(pool, fixture.handler)).toMatchObject({ failures: ['invalid_rss'] });
  const failedResults = await searchResults(owner);
  expect(failedResults).toMatchObject({
    latestScan: { status: 'failed', errorCode: 'invalid_rss' },
    vacancies: [{ status: 'applied' }],
  });
  expect(failedResults.scanHistory[0]).toMatchObject({
    id: failed.id,
    status: 'failed',
    foundCount: 0,
    matchedCount: 0,
    newCount: 0,
    errorCode: 'invalid_rss',
  });
});

test('imports Djinni fixtures with source-scoped IDs and a separate cache', async () => {
  const dou = await prepareDouFixture();
  const owner = await register();
  const douJob = await startDouJob(owner);
  expect(await runScanPass(pool, dou.handler)).toMatchObject({ failures: [] });
  const externalIds = dou.vacancies.flatMap(({ externalId }) =>
    externalId === null ? [] : [externalId],
  );
  const djinni = await prepareRssFixture('djinni', externalIds);
  const newOwner = await register();
  expect(await saveProfile(newOwner)).toMatchObject({ enabledSources: ['djinni'] });
  const [matching] = djinni.vacancies;
  if (!matching) throw new Error('Expected a matching Djinni fixture vacancy');
  await allowNextScan(owner.id);
  const job = await startFixtureJob(owner, ['dou', 'djinni']);
  const snapshot = (await jobs(owner.id)).find(({ id }) => id === job.id)?.profile_snapshot;
  expect(typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot).toMatchObject({
    version: 3,
    mode: 'djinni_fixture',
    sources: ['djinni'],
  });
  expect(await runScanPass(pool, djinni.handler)).toMatchObject({ failures: [] });
  expect(await tasks(job.id)).toMatchObject([
    { code: 'djinni', status: 'completed', found_count: 2, matched_count: 1, new_count: 1 },
  ]);
  expect(await tasks(douJob.id)).toMatchObject([{ code: 'dou', status: 'completed' }]);
  expect((await searchResults(owner)).vacancies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: 'DOU', url: dou.vacancies[0]?.url }),
      expect.objectContaining({ source: 'Djinni', url: matching.url }),
    ]),
  );
  const [catalog] = await pool.execute<RowDataPacket[]>(
    'SELECT s.code FROM vacancies v JOIN sources s ON s.id = v.source_id WHERE v.external_id = ? ORDER BY s.code',
    [matching.externalId],
  );
  expect(catalog).toEqual([{ code: 'djinni' }, { code: 'dou' }]);
  expect(await cacheLocation(dou.paths.cache, 'djinni_fixture')).not.toBe(
    await cacheLocation(dou.paths.cache),
  );
  await writeFile(djinni.paths.source, '<invalid');
  await allowNextScan(owner.id);
  const repeat = await startFixtureJob(owner);
  expect(await runScanPass(pool, djinni.handler)).toMatchObject({ failures: [] });
  expect(await tasks(repeat.id)).toMatchObject([
    { found_count: 2, matched_count: 1, new_count: 0 },
  ]);
});

test('imports both live RSS feeds through fixed endpoints and reuses separate caches', async () => {
  const dou = await prepareDouFixture();
  const djinni = await prepareRssFixture('djinni');
  process.env.RSS_SOURCE_MODE = 'live_rss';
  const owner = await register();
  const job = await startFixtureJob(owner);
  const formerFetch = globalThis.fetch;
  const liveCalls: string[] = [];
  const feeds = new Map([
    ['https://jobs.dou.ua/vacancies/feeds/', dou.body],
    ['https://djinni.co/jobs/rss/', djinni.body],
  ]);
  const urls = [...dou.vacancies, ...djinni.vacancies].map(({ url }) => url);
  const previousCleanup = cleanFixture;
  cleanFixture = async () => {
    try {
      await pool.execute('DELETE FROM vacancies WHERE normalized_url IN (?, ?, ?, ?)', urls);
    } finally {
      await previousCleanup?.();
    }
  };

  const mockedFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url.startsWith(base + '/')) return formerFetch(input, init);
    const body = feeds.get(url);
    if (!body) throw new Error('Unexpected feed endpoint');
    liveCalls.push(url);
    expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    return Promise.resolve(
      new Response(body, { headers: { 'Content-Type': 'application/rss+xml' } }),
    );
  });
  const handler = createLiveRssHandler(pool, dou.paths.cache);
  try {
    expect(await runScanPass(pool, handler)).toMatchObject({ failures: [] });
    expect(liveCalls).toEqual([...feeds.keys()]);
    expect(await tasks(job.id)).toMatchObject([
      { code: 'dou', status: 'completed', new_count: 1 },
      { code: 'djinni', status: 'completed', new_count: 1 },
    ]);
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT external_id FROM vacancies WHERE normalized_url IN (?, ?, ?, ?)',
      urls,
    );
    expect(rows).toEqual(Array.from({ length: 4 }, () => ({ external_id: null })));
    expect((await searchResults(owner)).isFixtureMode).toBe(false);
    await allowNextScan(owner.id);
    const next = await startFixtureJob(owner);
    expect(await runScanPass(pool, handler)).toMatchObject({ failures: [] });
    expect(liveCalls).toHaveLength(2);
    expect(await tasks(next.id)).toMatchObject([
      { status: 'completed', new_count: 0 },
      { status: 'completed', new_count: 0 },
    ]);
  } finally {
    mockedFetch.mockRestore();
  }
});

test('completes the same two-source scan after a transient Djinni failure', async () => {
  const dou = await prepareDouFixture();
  const djinni = await prepareRssFixture('djinni');
  process.env.RSS_SOURCE_MODE = 'both_fixtures';
  const owner = await register();
  const job = await startFixtureJob(owner);
  const handler = vi.fn(createBothFixturesHandler(pool, { dou: dou.paths, djinni: djinni.paths }));

  await rm(djinni.paths.source);
  expect(await runScanPass(pool, handler)).toMatchObject({ steps: 2, failures: [] });
  expect(await tasks(job.id)).toMatchObject([
    { code: 'dou', status: 'completed', attempts: 1 },
    { code: 'djinni', status: 'queued', attempts: 1, error_code: 'source_error' },
  ]);
  const beforeRetry = await searchResults(owner);
  expect(beforeRetry).toMatchObject({ hasActiveScans: true, vacancies: [{ source: 'DOU' }] });

  await writeFile(djinni.paths.source, djinni.body);
  await pool.execute("UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code = 'djinni'");
  await makeDue(job.id);
  handler.mockClear();
  expect(await runScanPass(pool, handler)).toMatchObject({ steps: 1, failures: [] });
  expect(handler.mock.calls.map(([task]) => task.sourceCode)).toEqual(['djinni']);
  expect(await tasks(job.id)).toMatchObject([
    { status: 'completed', attempts: 1, new_count: 1 },
    { status: 'completed', attempts: 2, new_count: 1, error_code: null },
  ]);
  expect((await jobs(owner.id))[0]).toMatchObject({
    status: 'completed',
    finished_at: expect.any(Date),
  });
  expect(await searchResults(owner)).toMatchObject({
    hasActiveScans: false,
    scanHistory: [
      {
        id: job.id,
        status: 'completed',
        foundCount: 4,
        matchedCount: 2,
        newCount: 2,
        errorCode: null,
      },
    ],
  });
});

test('retries Djinni after DOU succeeds, finalizes a partial failure and preserves results after recovery', async () => {
  const dou = await prepareDouFixture();
  const djinni = await prepareRssFixture('djinni');
  process.env.RSS_SOURCE_MODE = 'both_fixtures';
  const owner = await register();
  expect(await saveProfile(owner)).toMatchObject({ enabledSources: ['dou', 'djinni'] });
  const job = await startFixtureJob(owner);
  const [storedJob] = await jobs(owner.id);
  const snapshot = storedJob?.profile_snapshot;
  expect(typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot).toMatchObject({
    version: 4,
    mode: 'both_fixtures',
    sources: ['dou', 'djinni'],
  });

  // Simulate a transient read error, then let the retry encounter a malformed feed.
  await rm(djinni.paths.source);
  const dispatch = createBothFixturesHandler(pool, { dou: dou.paths, djinni: djinni.paths });
  const handler = vi.fn(dispatch);
  expect(await runScanPass(pool, handler)).toMatchObject({ steps: 2, failures: [] });
  expect(handler.mock.calls.map(([task]) => task.sourceCode)).toEqual(['dou', 'djinni']);
  expect(await tasks(job.id)).toMatchObject([
    { code: 'dou', status: 'completed', attempts: 1, new_count: 1 },
    { code: 'djinni', status: 'queued', attempts: 1, error_code: 'source_error' },
  ]);
  expect((await jobs(owner.id))[0]).toMatchObject({ status: 'running', finished_at: null });
  const beforeRetry = await searchResults(owner);
  expect(beforeRetry.vacancies).toMatchObject([{ source: 'DOU' }]);

  await writeFile(djinni.paths.source, '<invalid');
  await pool.execute("UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code = 'djinni'");
  await makeDue(job.id);
  handler.mockClear();
  expect(await runScanPass(pool, handler)).toMatchObject({ steps: 1, failures: ['invalid_rss'] });
  expect(handler.mock.calls.map(([task]) => task.sourceCode)).toEqual(['djinni']);
  expect(await tasks(job.id)).toMatchObject([
    { code: 'dou', status: 'completed', attempts: 1, new_count: 1, lease_token: null },
    { code: 'djinni', status: 'failed', attempts: 2, error_code: 'invalid_rss', lease_token: null },
  ]);
  expect((await jobs(owner.id))[0]).toMatchObject({
    status: 'partial_failed',
    finished_at: expect.any(Date),
  });
  const partial = await searchResults(owner);
  expect(partial.vacancies).toEqual(beforeRetry.vacancies);
  expect(partial).toMatchObject({
    hasActiveScans: false,
    scanHistory: [
      {
        id: job.id,
        status: 'partial_failed',
        foundCount: 2,
        matchedCount: 1,
        newCount: 1,
        errorCode: 'invalid_rss',
      },
    ],
  });

  await writeFile(djinni.paths.source, djinni.body);
  await pool.execute("UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE code = 'djinni'");
  await allowNextScan(owner.id);
  const recovery = await startFixtureJob(owner);
  expect(await runScanPass(pool, dispatch)).toMatchObject({ steps: 2, failures: [] });
  expect(await tasks(recovery.id)).toMatchObject([
    { code: 'dou', status: 'completed', new_count: 0 },
    { code: 'djinni', status: 'completed', new_count: 1 },
  ]);
  const recovered = await searchResults(owner);
  expect(recovered.vacancies).toHaveLength(2);
  expect(recovered.vacancies).toEqual(expect.arrayContaining(beforeRetry.vacancies));
  expect(recovered).toMatchObject({
    hasActiveScans: false,
    scanHistory: [
      { id: recovery.id, status: 'completed', foundCount: 4, matchedCount: 2, newCount: 1 },
      { id: job.id, status: 'partial_failed' },
    ],
  });
});

test('limits owner history to ten scans while detecting older active scans independently of vacancy filters', async () => {
  const owner = await register();
  const other = await register();
  const profile = await saveProfile(owner);
  const otherProfile = await saveProfile(other);
  const oldest = new Date('2026-01-02T03:04:05.000Z');
  const earlier = new Date('2026-01-02T03:04:05.001Z');
  const latest = new Date('2026-01-02T03:04:05.002Z');
  const dates = [latest, oldest, ...Array.from({ length: 10 }, () => earlier)];
  await pool.execute(
    `INSERT INTO scan_jobs (user_id, search_profile_id, idempotency_key, profile_snapshot, status, created_at)
     VALUES ${[...dates, latest].map(() => "(?, ?, ?, JSON_OBJECT(), 'completed', ?)").join(', ')}`,
    [
      ...dates.flatMap((date) => [owner.id, profile.id, randomBytes(16), date]),
      other.id,
      otherProfile.id,
      randomBytes(16),
      latest,
    ],
  );
  const [[first, older, ...rest]] = await pool.execute<(RowDataPacket & { id: string })[]>(
    'SELECT id FROM scan_jobs WHERE user_id = ? ORDER BY id',
    [owner.id],
  );
  const expected = [first, ...rest.reverse().slice(0, 9)].map(({ id }, index) => ({
    id,
    status: 'completed',
    createdAt: (index === 0 ? latest : earlier).toISOString(),
    foundCount: 0,
    matchedCount: 0,
    newCount: 0,
    errorCode: null,
  }));

  await pool.execute("UPDATE scan_jobs SET status = 'queued' WHERE user_id = ? AND id = ?", [
    owner.id,
    older.id,
  ]);
  const unfiltered = await searchResults(owner);
  const filtered = await searchResults(owner, '?page=2&status=archived&source=dou');
  expect(unfiltered.scanHistory).toEqual(expected);
  expect(filtered.scanHistory).toEqual(expected);
  expect(unfiltered.hasActiveScans).toBe(true);
  expect(filtered.hasActiveScans).toBe(true);
  expect(filtered.latestScan).toEqual({
    id: first.id,
    status: 'completed',
    matchedCount: 0,
    errorCode: null,
  });
  const otherResults = await searchResults(other);
  expect(otherResults.scanHistory).toHaveLength(1);
  expect(otherResults.latestScan?.id).not.toBe(first.id);
  expect(otherResults.hasActiveScans).toBe(false);

  await pool.execute("UPDATE scan_jobs SET status = 'running' WHERE user_id = ? AND id = ?", [
    owner.id,
    older.id,
  ]);
  expect((await searchResults(owner)).hasActiveScans).toBe(true);

  await pool.execute("UPDATE scan_jobs SET status = 'completed' WHERE user_id = ? AND id = ?", [
    owner.id,
    older.id,
  ]);
  expect(await searchResults(owner)).toMatchObject({
    scanHistory: expected,
    hasActiveScans: false,
  });
});

test('defers a locked cache and busy source, rejects an expired source token, and reports bad RSS', async () => {
  const fixture = await prepareDouFixture();
  const owner = await register();
  const job = await startDouJob(owner);
  const path = await cacheLocation(fixture.paths.cache);
  const key = 'job-scout-rss:' + sha256(path).toString('hex').slice(0, 40);
  const other = await pool.getConnection();
  try {
    await other.execute('SELECT GET_LOCK(?, 0)', [key]);
    expect(await runScanPass(pool, fixture.handler)).toMatchObject({ steps: 1, failures: [] });
    expect((await tasks(job.id))[0]).toMatchObject({ status: 'queued', attempts: 0 });
  } finally {
    other.destroy();
  }
  await vi.waitFor(async () => {
    const [[keyState]] = await pool.execute<RowDataPacket[]>('SELECT IS_FREE_LOCK(?) AS isFree', [
      key,
    ]);
    expect(keyState?.isFree).toBe(1);
  });
  expect(await fixtureSource()).toMatchObject({ last_fetched_at: null });

  const peer = await pool.getConnection();
  const worker = await pool.getConnection();
  const { id } = await fixtureSource();
  try {
    const first = await reserveFixtureSource(peer, id);
    if (first.kind !== 'reserved') throw new Error('Expected the first source lease');
    await makeDue(job.id);
    expect(await runScanPass(pool, fixture.handler)).toMatchObject({ steps: 1, failures: [] });
    expect((await tasks(job.id))[0]).toMatchObject({ status: 'queued', attempts: 0 });

    await worker.execute(
      'UPDATE sources SET fetch_locked_until = UTC_TIMESTAMP(3), next_allowed_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [id],
    );
    const second = await reserveFixtureSource(worker, id);
    if (second.kind !== 'reserved') throw new Error('Expected source lease takeover');
    expect(await acceptFixtureSource(peer, id, first.lease)).toBeUndefined();
    await releaseFixtureSource(peer, id, first.lease);
    expect((await fixtureSource()).fetch_lease_token).toEqual(second.lease.token);
    await releaseFixtureSource(worker, id, second.lease);
    expect((await fixtureSource()).next_allowed_at).toBeInstanceOf(Date);
  } finally {
    peer.release();
    worker.release();
  }
  await pool.execute('UPDATE sources SET next_allowed_at = UTC_TIMESTAMP(3) WHERE id = ?', [id]);
  await makeDue(job.id);
  await writeFile(fixture.paths.source, '<invalid');
  expect(await runScanPass(pool, fixture.handler)).toMatchObject({ failures: ['invalid_rss'] });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await searchResults(owner)).toMatchObject({
    latestScan: { status: 'failed', errorCode: 'invalid_rss' },
    vacancies: [],
  });
});

test('checks the task lease on every write and rolls back an incomplete sighting before retry', async () => {
  const fixture = await prepareDouFixture();
  const owner = await register();
  const job = await startDouJob(owner);
  const worker = await pool.getConnection();
  try {
    const first = await nextScanStep(worker, 'first');
    if (first?.kind !== 'claimed') throw new Error('Expected claimed task');
    await expireLease(job.id);
    expect(await saveScanResults(worker, first.claim, fixture.result)).toBe(false);
    expect(await searchResults(owner)).toMatchObject({ vacancies: [] });
    await nextScanStep(worker, 'second');
    await makeDue(job.id);
    const second = await nextScanStep(worker, 'second');
    if (second?.kind !== 'claimed') throw new Error('Expected reclaimed task');

    const execute = worker.execute.bind(worker);
    const write = vi.spyOn(worker, 'execute').mockImplementation((sql, values) => {
      const statement = typeof sql === 'string' ? String(sql) : sql.sql;
      if (statement.includes('INSERT INTO vacancy_sightings')) {
        return Promise.reject(new Error('Simulated failure before the sighting commit'));
      }
      return execute(sql, values);
    });
    try {
      await expect(saveScanResults(worker, second.claim, fixture.result)).rejects.toThrow(
        'Simulated failure',
      );
    } finally {
      write.mockRestore();
    }
    expect(await searchResults(owner)).toMatchObject({ vacancies: [] });

    expect(await saveScanResults(worker, second.claim, fixture.result)).toBe(true);
    const [matching, excluded] = fixture.vacancies;
    if (!matching?.externalId || !excluded)
      throw new Error('Expected two distinct fixture vacancies');
    const thirdUrl = matching.url.replace(matching.externalId, fixture.thirdId);
    expect(
      await saveScanResults(worker, second.claim, {
        observedAt: fixture.result.observedAt,
        matches: [
          { vacancy: excluded, matchesProfile: true },
          {
            vacancy: {
              ...matching,
              url: thirdUrl,
              externalId: fixture.thirdId,
              urlHash: sha256(thirdUrl),
              contentHash: sha256(thirdUrl),
            },
            matchesProfile: true,
          },
        ],
      }),
    ).toBe(true);
    await finishScanClaim(worker, second.claim, { kind: 'completed' });
    expect((await tasks(job.id))[0]).toMatchObject({
      found_count: 3,
      matched_count: 2,
      new_count: 2,
      attempts: 2,
    });
  } finally {
    worker.release();
  }
});

test('records only one global insertion for competing tasks on independent connections', async () => {
  const fixture = await prepareDouFixture();
  const firstOwner = await register();
  const secondOwner = await register();
  const firstJob = await startDouJob(firstOwner);
  const secondJob = await startDouJob(secondOwner);
  const [match] = fixture.result.matches;
  if (!match) throw new Error('Expected a matching fixture vacancy');
  const result = { ...fixture.result, matches: [match] };

  const [first, second] = await Promise.all([pool.getConnection(), pool.getConnection()]);
  try {
    const firstStep = await nextScanStep(first, 'first');
    const secondStep = await nextScanStep(second, 'second');
    if (firstStep?.kind !== 'claimed' || secondStep?.kind !== 'claimed') {
      throw new Error('Expected two independently claimed tasks');
    }
    expect(
      await Promise.allSettled([
        saveScanResults(first, firstStep.claim, result),
        saveScanResults(second, secondStep.claim, result),
      ]),
    ).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'fulfilled', value: true },
    ]);
    await finishScanClaim(first, firstStep.claim, { kind: 'completed' });
    await finishScanClaim(second, secondStep.claim, { kind: 'completed' });

    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT v.id, s.is_new_global FROM scan_tasks t
       JOIN vacancy_sightings s ON s.scan_task_id = t.id
       JOIN vacancies v ON v.id = s.vacancy_id
       WHERE t.scan_job_id IN (?, ?) ORDER BY s.is_new_global`,
      [firstJob.id, secondJob.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.is_new_global)).toEqual([0, 1]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(1);
  } finally {
    first.release();
    second.release();
  }
});

test('does not overwrite a newer observation and keeps partial results visible on an identity conflict', async () => {
  const fixture = await prepareDouFixture();
  const owner = await register();
  const first = await startDouJob(owner);
  const [matching, excluded] = fixture.vacancies;
  if (!matching?.externalId || !excluded)
    throw new Error('Expected two distinct fixture vacancies');
  const clock = new Date();
  const prepare = (vacancies: DouVacancy[], observedAt = clock) => ({
    kind: 'prepared' as const,
    result: {
      observedAt,
      matches: vacancies.map((vacancy) => ({ vacancy, matchesProfile: true })),
    },
  });

  const collision = { ...excluded, urlHash: matching.urlHash };
  expect(await runScanPass(pool, async () => prepare([matching, collision]))).toMatchObject({
    failures: ['vacancy_identity_conflict'],
  });
  expect((await tasks(first.id))[0]).toMatchObject({
    status: 'failed',
    found_count: 1,
    matched_count: 1,
    new_count: 1,
  });
  expect(await searchResults(owner)).toMatchObject({
    latestScan: { status: 'failed', errorCode: 'vacancy_identity_conflict' },
    vacancies: [{ title: matching.title }],
  });
  await pool.execute(
    "UPDATE vacancies SET description = 'Full text', description_fetched_at = UTC_TIMESTAMP(3) WHERE external_id = ?",
    [matching.externalId],
  );
  await allowNextScan(owner.id);
  await startDouJob(owner);
  const older = { ...matching, title: 'Stale content', contentHash: sha256('stale') };
  expect(
    await runScanPass(pool, async () => prepare([older], new Date(clock.getTime() - 10))),
  ).toMatchObject({
    failures: [],
  });
  const [[stored]] = await pool.execute<RowDataPacket[]>(
    'SELECT title, content_hash, description, last_seen_at FROM vacancies WHERE external_id = ?',
    [matching.externalId],
  );
  expect(stored).toMatchObject({
    title: matching.title,
    content_hash: matching.contentHash,
    description: 'Full text',
    last_seen_at: clock,
  });
});

function prepareDouFixture() {
  return prepareRssFixture('dou');
}

async function prepareRssFixture(code: 'dou' | 'djinni', externalIds?: string[]) {
  const original = await fixtureSource(code);
  if (original.enabled || original.hasActiveLease) {
    throw new Error('Fixture integration requires a disabled and idle source');
  }
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'job-scout-integration-')));
  const paths = { source: join(directory, code + '.xml'), cache: join(directory, 'cache') };
  const id = String(randomInt(1_000_000_000, 10_000_000_000)) + Date.now().toString().slice(-5);
  const first = externalIds?.[0] ?? id + '01';
  const second = externalIds?.[1] ?? id + '02';
  const third = id + '03';
  const cleanPrevious = cleanFixture;
  cleanFixture = async () => {
    try {
      await pool.execute('DELETE FROM vacancies WHERE source_id = ? AND external_id IN (?, ?, ?)', [
        original.id,
        first,
        second,
        third,
      ]);
      await pool.execute(
        'UPDATE sources SET last_fetched_at = ?, next_allowed_at = ?, fetch_locked_until = ?, fetch_lease_token = ? WHERE id = ?',
        [
          original.last_fetched_at,
          original.next_allowed_at,
          original.fetch_locked_until,
          original.fetch_lease_token,
          original.id,
        ],
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
      await cleanPrevious?.();
    }
  };
  process.env.RSS_SOURCE_MODE = code === 'dou' ? 'dou_fixture' : 'djinni_fixture';
  await pool.execute(
    'UPDATE sources SET last_fetched_at = NULL, next_allowed_at = NULL, fetch_locked_until = NULL, fetch_lease_token = NULL WHERE id = ?',
    [original.id],
  );
  const buffer = await readFile(`fixtures/rss/${code}.xml`, 'utf8');
  const [firstFixtureId, secondFixtureId] =
    code === 'dou'
      ? ['99000000000000001', '99000000000000002']
      : ['99000000000000003', '99000000000000004'];
  const body = buffer.replaceAll(firstFixtureId, first).replaceAll(secondFixtureId, second);
  await writeFile(paths.source, body, { mode: 0o600 });
  const vacancies = (code === 'dou' ? parseDouFeed : parseDjinniFeed)(body);
  return {
    paths,
    body,
    thirdId: third,
    handler:
      code === 'dou'
        ? createDouFixtureHandler(pool, paths)
        : createFixtureHandler(pool, 'djinni_fixture', paths),
    vacancies,
    result: {
      observedAt: new Date(),
      matches: vacancies.map((vacancy, index) => ({ vacancy, matchesProfile: index === 0 })),
    },
  };
}

async function fixtureSource(code = 'dou') {
  const [[source]] = await pool.execute<
    (RowDataPacket & {
      id: string;
      enabled: number;
      last_fetched_at: Date | null;
      next_allowed_at: Date | null;
      fetch_locked_until: Date | null;
      fetch_lease_token: Buffer | null;
      hasActiveLease: number | null;
    })[]
  >(
    'SELECT *, fetch_locked_until > UTC_TIMESTAMP(3) AS hasActiveLease FROM sources WHERE code = ?',
    [code],
  );
  if (!source) throw new Error('Fixture source missing');
  return source;
}

function startDouJob(owner: Session) {
  return startFixtureJob(owner);
}

async function startFixtureJob(owner: Session, codes?: string[]) {
  const profile = await saveProfile(owner, codes, {
    role: 'Backend',
    requiredTechnologies: ['TypeScript'],
    excludedKeywords: ['учебный'],
  });
  const response = await requestScan(owner, { searchProfileId: profile.id });
  expect(response.status).toBe(201);
  return readJob(response);
}

async function searchResults(owner: Session, query = '') {
  const response = await fetch(base + '/search-results' + query, {
    headers: sessionHeaders(owner),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return SearchResultsSchema.parse(await response.json());
}

async function observedAt(jobId: string) {
  const [rows] = await pool.execute<(RowDataPacket & { source_observed_at: Date })[]>(
    `SELECT s.source_observed_at FROM vacancy_sightings s JOIN scan_tasks t ON t.id = s.scan_task_id
     WHERE t.scan_job_id = ? ORDER BY s.vacancy_id`,
    [jobId],
  );
  return rows.map(({ source_observed_at }) => source_observed_at);
}

function allowNextScan(userId: string) {
  return pool.execute(
    'UPDATE scan_jobs SET created_at = UTC_TIMESTAMP(3) - INTERVAL 2 SECOND WHERE user_id = ?',
    [userId],
  );
}

test('rolls back deletion and fences a running scan without removing shared vacancies', async () => {
  const fixture = await prepareDouFixture();
  const other = await register();
  await startDouJob(other);
  expect(await runScanPass(pool, fixture.handler)).toMatchObject({ failures: [] });
  const retained = await searchResults(other);
  expect(retained.vacancies).toHaveLength(1);

  const owner = await register();
  const job = await startDouJob(owner);
  const worker = await pool.getConnection();
  const remove = () =>
    fetch(base + '/auth/delete-account', {
      method: 'POST',
      headers: sessionHeaders(owner),
      body: JSON.stringify({ password: 'scan-job-test-password' }),
    });
  try {
    const step = await nextScanStep(worker, 'deletion-test');
    if (step?.kind !== 'claimed') throw new Error('Expected claimed task');
    const { claim } = step;
    const matches = fixture.result.matches.filter((match) => match.matchesProfile);
    expect(matches).toHaveLength(1);
    expect(await saveScanResults(worker, claim, { ...fixture.result, matches })).toBe(true);
    const [vacancy] = (await searchResults(owner)).vacancies;
    if (!vacancy) throw new Error('Expected personal match');
    await saveTracking(owner, vacancy.id, { status: 'applied', note: 'Private note' });
    const before = await searchResults(owner);
    const sightings = async () => {
      const [rows] = await worker.execute<RowDataPacket[]>(
        'SELECT vacancy_id FROM vacancy_sightings WHERE scan_task_id = ?',
        [claim.taskId],
      );
      return rows;
    };
    expect(await sightings()).toHaveLength(1);
    const connect = pool.getConnection.bind(pool);
    const failedCommit = vi.fn().mockRejectedValue(new Error('Simulated deletion commit failure'));
    const checkout = vi.spyOn(pool, 'getConnection').mockImplementationOnce(async () => {
      const connection = await connect();
      vi.spyOn(connection, 'commit').mockImplementationOnce(failedCommit);
      return connection;
    });
    try {
      expect((await remove()).status).toBe(500);
      expect(failedCommit).toHaveBeenCalledOnce();
    } finally {
      checkout.mockRestore();
    }
    expect(await searchResults(owner)).toEqual(before);
    expect(await sightings()).toHaveLength(1);

    expect((await remove()).status).toBe(204);
    expect(await saveScanResults(worker, claim, fixture.result)).toBe(false);
    expect(await finishScanClaim(worker, claim, { kind: 'completed' })).toBeUndefined();
    expect(await sightings()).toEqual([]);
    expect(await tasks(job.id)).toEqual([]);
    expect(await jobs(owner.id)).toEqual([]);
    const [rows] = await worker.execute<RowDataPacket[]>(
      `SELECT id FROM users WHERE id = ?
       UNION ALL SELECT id FROM search_profiles WHERE user_id = ?
       UNION ALL SELECT id FROM user_vacancies WHERE user_id = ?`,
      [owner.id, owner.id, owner.id],
    );
    expect(rows).toEqual([]);
    expect(await searchResults(other)).toEqual(retained);
    expect((await fetch(base + '/search-results', { headers: sessionHeaders(owner) })).status).toBe(
      401,
    );
  } finally {
    worker.release();
  }
});
