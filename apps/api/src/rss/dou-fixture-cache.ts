import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { hasDatabaseErrorCode } from '../database/retry-transaction';
import { InvalidRss, parseDouFeed, RSS_MAX_BYTES, sha256 } from './parse-dou-feed';
import type { RssVacancy } from './parse-dou-feed';
import { DOU_FIXTURE_MODE } from './rss-mode';
import type { FixtureMode } from './rss-mode';

export const RSS_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_BYTES = 6 * RSS_MAX_BYTES + 1024;
const CACHE_FORMAT = 1;
export const CACHE_FILE = cacheFilename(DOU_FIXTURE_MODE);

function cacheFilename(mode: FixtureMode) {
  return sha256(JSON.stringify({ mode })).toString('hex') + '.json';
}

type CacheRecord = { body: string; observedAt: number; fetchedAt: number };
export type FixtureFeed = { vacancies: RssVacancy[]; observedAt: Date };

export async function cacheLocation(
  directory: string,
  mode: FixtureMode = DOU_FIXTURE_MODE,
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dir = await lstat(directory);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || (await realpath(directory)) !== directory) {
    throw new Error('RSS cache directory must be private');
  }
  return join(directory, cacheFilename(mode));
}

export async function readFixtureCache(
  path: string,
  now: Date,
  parseFeed = parseDouFeed,
): Promise<FixtureFeed | undefined> {
  const record = await readValidCache(path, parseFeed);
  if (record && record.fetchedAt > now.getTime()) return;
  if (!record || now.getTime() - record.fetchedAt >= RSS_CACHE_TTL_MS) return;
  return { vacancies: record.vacancies, observedAt: new Date(record.observedAt) };
}

async function readValidCache(path: string, parseFeed: typeof parseDouFeed) {
  const record = await readCacheRecord(path);
  if (!record) return;
  try {
    return { ...record, vacancies: parseFeed(record.body) };
  } catch (error) {
    if (!(error instanceof InvalidRss)) throw error;
  }
}

export async function publishFixtureCache(
  path: string,
  body: string,
  observedAt: Date,
  fetchedAt: Date,
  signal: AbortSignal,
  parseFeed = parseDouFeed,
): Promise<void> {
  const previous = await readValidCache(path, parseFeed);
  if (
    previous &&
    previous.fetchedAt <= fetchedAt.getTime() &&
    previous.observedAt >= observedAt.getTime()
  ) {
    return;
  }

  const temporary = path + '.' + randomUUID() + '.tmp';
  signal.throwIfAborted();
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(
        JSON.stringify({
          version: CACHE_FORMAT,
          observedAt: observedAt.getTime(),
          fetchedAt: fetchedAt.getTime(),
          body,
        }),
        { signal },
      );
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readBoundedUtf8(
  path: string,
  maxBytes: number,
  isPrivate = false,
): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes || (isPrivate && (stat.mode & 0o077) !== 0)) {
      throw new InvalidRss();
    }
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new InvalidRss();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
    } catch {
      throw new InvalidRss();
    }
  } finally {
    await file.close();
  }
}

async function readCacheRecord(path: string): Promise<CacheRecord | undefined> {
  try {
    const value: unknown = JSON.parse(await readBoundedUtf8(path, MAX_CACHE_BYTES, true));
    if (isCacheRecord(value)) return value;
  } catch (error) {
    if (
      !(error instanceof SyntaxError) &&
      !(error instanceof InvalidRss) &&
      !hasDatabaseErrorCode(error, 'ENOENT')
    ) {
      throw error;
    }
  }
}

function isCacheRecord(value: unknown): value is CacheRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === CACHE_FORMAT &&
    'observedAt' in value &&
    typeof value.observedAt === 'number' &&
    Number.isSafeInteger(value.observedAt) &&
    value.observedAt > 0 &&
    'fetchedAt' in value &&
    typeof value.fetchedAt === 'number' &&
    Number.isSafeInteger(value.fetchedAt) &&
    value.fetchedAt >= value.observedAt &&
    'body' in value &&
    typeof value.body === 'string'
  );
}
