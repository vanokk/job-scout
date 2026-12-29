import { resolve } from 'node:path';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

import { databaseNow } from '../database/database-clock';
import type { ScanTaskHandler } from '../scan-jobs/scan-worker';
import type { AttemptOutcome } from '../scan-jobs/scan-worker-policy';
import { matchesSearchCriteria } from '../search-profile/matches-search-criteria';
import {
  cacheLocation,
  publishFixtureCache,
  readBoundedUtf8,
  readFixtureCache,
} from './dou-fixture-cache';
import type { FixtureFeed } from './dou-fixture-cache';
import { InvalidRss, parseDjinniFeed, parseDouFeed, RSS_MAX_BYTES, sha256 } from './parse-dou-feed';
import {
  BOTH_FIXTURES_MODE,
  DJINNI_FIXTURE_MODE,
  DJINNI_SOURCE,
  DOU_FIXTURE_MODE,
  DOU_SOURCE,
  fixtureMode,
  sourceForFixture,
} from './rss-mode';
import type { FixtureMode, SingleFixtureMode } from './rss-mode';
import { acceptFixtureSource, releaseFixtureSource, reserveFixtureSource } from './source-lease';

const root = resolve(__dirname, '../../../..');
type FixturePaths = { source: string; cache: string };

function defaultPaths(mode: SingleFixtureMode): FixturePaths {
  const source = sourceForFixture(mode);
  return {
    source: resolve(root, 'fixtures/rss', source + '.xml'),
    cache: resolve(root, 'storage/cache/rss', source),
  };
}

type LoadResult =
  { kind: 'loaded'; feed: FixtureFeed } | Exclude<AttemptOutcome, { kind: 'completed' }>;
type LockRow = RowDataPacket & { result: number | null };

export function createDouFixtureHandler(pool: Pool, paths?: FixturePaths): ScanTaskHandler {
  return createFixtureHandler(pool, DOU_FIXTURE_MODE, paths);
}

export function createFixtureHandler(
  pool: Pool,
  mode: SingleFixtureMode,
  paths = defaultPaths(mode),
  expectedMode: FixtureMode = mode,
): ScanTaskHandler {
  return async ({ sourceCode, sourceId, snapshot }, signal) => {
    if (
      fixtureMode() !== expectedMode ||
      sourceCode !== sourceForFixture(mode) ||
      snapshot.version === 1 ||
      snapshot.mode !== expectedMode ||
      !snapshot.sources.some((source) => source === sourceCode)
    ) {
      return { kind: 'failed', errorCode: 'source_handler_unavailable' };
    }
    const result = await loadFixture(pool, sourceId, paths, signal, mode);
    if (result.kind !== 'loaded') return result;
    return {
      kind: 'prepared',
      result: {
        observedAt: result.feed.observedAt,
        matches: result.feed.vacancies.map((vacancy) => ({
          vacancy,
          matchesProfile: matchesSearchCriteria(vacancy, snapshot.criteria),
        })),
      },
    };
  };
}

export function createBothFixturesHandler(
  pool: Pool,
  paths?: { dou: FixturePaths; djinni: FixturePaths },
): ScanTaskHandler {
  const dou = createFixtureHandler(pool, DOU_FIXTURE_MODE, paths?.dou, BOTH_FIXTURES_MODE);
  const djinni = createFixtureHandler(pool, DJINNI_FIXTURE_MODE, paths?.djinni, BOTH_FIXTURES_MODE);
  return (task, signal) => {
    if (task.sourceCode === DOU_SOURCE) return dou(task, signal);
    if (task.sourceCode === DJINNI_SOURCE) return djinni(task, signal);
    return Promise.resolve({ kind: 'failed', errorCode: 'source_handler_unavailable' });
  };
}

async function loadFixture(
  pool: Pool,
  sourceId: string,
  paths: FixturePaths,
  signal: AbortSignal,
  mode: SingleFixtureMode,
): Promise<LoadResult> {
  const path = await cacheLocation(paths.cache, mode);
  const parseFeed = mode === DOU_FIXTURE_MODE ? parseDouFeed : parseDjinniFeed;
  signal.throwIfAborted();

  // The worker can give up its task connection while an aborted file operation unwinds.
  const connection = await pool.getConnection();
  let canRelease = true;
  try {
    signal.throwIfAborted();
    const cached = await readFixtureCache(path, await databaseNow(connection), parseFeed);
    if (cached) return { kind: 'loaded', feed: cached };

    const key = 'job-scout-rss:' + sha256(path).toString('hex').slice(0, 40);
    signal.throwIfAborted();
    canRelease = false;
    const [[locked]] = await connection.execute<LockRow[]>('SELECT GET_LOCK(?, 0) AS result', [
      key,
    ]);
    if (locked?.result === 0) {
      canRelease = true;
      return { kind: 'deferred' };
    }
    if (locked?.result !== 1) throw new Error('RSS cache lock unavailable');

    try {
      signal.throwIfAborted();
      const updated = await readFixtureCache(path, await databaseNow(connection), parseFeed);
      if (updated) return { kind: 'loaded', feed: updated };
      return await refreshFixture(
        connection,
        sourceId,
        paths.source,
        path,
        signal,
        mode,
        parseFeed,
      );
    } finally {
      canRelease = await releaseCacheLock(connection, key);
    }
  } finally {
    if (canRelease) connection.release();
    else connection.destroy();
  }
}

async function releaseCacheLock(connection: PoolConnection, key: string): Promise<true> {
  const [[unlocked]] = await connection.execute<LockRow[]>('SELECT RELEASE_LOCK(?) AS result', [
    key,
  ]);
  if (unlocked?.result !== 1) throw new Error('RSS cache lock was lost');
  return true;
}

async function refreshFixture(
  connection: PoolConnection,
  sourceId: string,
  source: string,
  cache: string,
  signal: AbortSignal,
  mode: SingleFixtureMode,
  parseFeed: typeof parseDouFeed,
): Promise<LoadResult> {
  const sourceCode = sourceForFixture(mode);
  signal.throwIfAborted();
  const reserved = await reserveFixtureSource(connection, sourceId, sourceCode);
  if (reserved.kind === 'deferred') return reserved;
  if (reserved.kind === 'disabled') return { kind: 'failed', errorCode: 'source_disabled' };
  const { lease } = reserved;
  let accepted = false;
  try {
    signal.throwIfAborted();
    const body = await readBoundedUtf8(source, RSS_MAX_BYTES);
    const vacancies = parseFeed(body);
    signal.throwIfAborted();
    const fetchedAt = await acceptFixtureSource(connection, sourceId, lease, sourceCode);
    if (!fetchedAt) return { kind: 'retry', errorCode: 'source_error' };
    accepted = true;

    await publishFixtureCache(cache, body, lease.observedAt, fetchedAt, signal, parseFeed);
    return { kind: 'loaded', feed: { vacancies, observedAt: lease.observedAt } };
  } catch (error) {
    if (error instanceof InvalidRss) return { kind: 'failed', errorCode: 'invalid_rss' };
    throw error;
  } finally {
    if (!accepted) await releaseFixtureSource(connection, sourceId, lease);
  }
}
