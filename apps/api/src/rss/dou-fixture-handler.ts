import { resolve } from 'node:path';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

import { databaseNow } from '../database/database-clock';
import type { ScanTaskHandler } from '../scan-jobs/scan-worker';
import type { AttemptOutcome } from '../scan-jobs/scan-worker-policy';
import { matchesSearchCriteria } from '../search-profile/matches-search-criteria';
import { cacheLocation, publishDouCache, readBoundedUtf8, readDouCache } from './dou-fixture-cache';
import type { DouFeed } from './dou-fixture-cache';
import { InvalidRss, parseDouFeed, RSS_MAX_BYTES, sha256 } from './parse-dou-feed';
import { DOU_SOURCE, isDouFixtureMode } from './rss-mode';
import { acceptFixtureSource, releaseFixtureSource, reserveFixtureSource } from './source-lease';

const root = resolve(__dirname, '../../../..');
const defaultPaths = {
  source: resolve(root, 'fixtures/rss/dou.xml'),
  cache: resolve(root, 'storage/cache/rss/dou'),
};

type LoadResult =
  { kind: 'loaded'; feed: DouFeed } | Exclude<AttemptOutcome, { kind: 'completed' }>;
type LockRow = RowDataPacket & { result: number | null };

export function createDouFixtureHandler(pool: Pool, paths = defaultPaths): ScanTaskHandler {
  return async ({ sourceCode, sourceId, snapshot }, signal) => {
    if (!isDouFixtureMode() || sourceCode !== DOU_SOURCE || snapshot.version !== 2) {
      return { kind: 'failed', errorCode: 'source_handler_unavailable' };
    }
    const result = await loadFixture(pool, sourceId, paths, signal);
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

async function loadFixture(
  pool: Pool,
  sourceId: string,
  paths: typeof defaultPaths,
  signal: AbortSignal,
): Promise<LoadResult> {
  const path = await cacheLocation(paths.cache);
  signal.throwIfAborted();

  // The worker can give up its task connection while an aborted file operation unwinds.
  const connection = await pool.getConnection();
  let canRelease = true;
  try {
    signal.throwIfAborted();
    const cached = await readDouCache(path, await databaseNow(connection));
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
      const updated = await readDouCache(path, await databaseNow(connection));
      if (updated) return { kind: 'loaded', feed: updated };
      return await refreshFixture(connection, sourceId, paths.source, path, signal);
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
): Promise<LoadResult> {
  signal.throwIfAborted();
  const reserved = await reserveFixtureSource(connection, sourceId);
  if (reserved.kind === 'deferred') return reserved;
  if (reserved.kind === 'disabled') return { kind: 'failed', errorCode: 'source_disabled' };
  const { lease } = reserved;
  let accepted = false;
  try {
    signal.throwIfAborted();
    const body = await readBoundedUtf8(source, RSS_MAX_BYTES);
    const vacancies = parseDouFeed(body);
    signal.throwIfAborted();
    const fetchedAt = await acceptFixtureSource(connection, sourceId, lease);
    if (!fetchedAt) return { kind: 'retry', errorCode: 'source_error' };
    accepted = true;

    await publishDouCache(cache, body, lease.observedAt, fetchedAt, signal);
    return { kind: 'loaded', feed: { vacancies, observedAt: lease.observedAt } };
  } catch (error) {
    if (error instanceof InvalidRss) return { kind: 'failed', errorCode: 'invalid_rss' };
    throw error;
  } finally {
    if (!accepted) await releaseFixtureSource(connection, sourceId, lease);
  }
}
