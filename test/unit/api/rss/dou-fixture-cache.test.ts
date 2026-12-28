import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';

import {
  cacheLocation,
  publishDouCache,
  readDouCache,
  RSS_CACHE_TTL_MS,
} from '../../../../apps/api/src/rss/dou-fixture-cache';

const base = new Date('2026-12-29T08:00:00Z');
const signal = new AbortController().signal;
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temporaryCache() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'job-scout-rss-')));
  directories.push(root);
  return cacheLocation(join(root, 'cache', 'dou'));
}

test('reuses the original observation until the 15 minute TTL without refreshing file metadata', async () => {
  const path = await temporaryCache();
  const body = await readFile('fixtures/rss/dou.xml', 'utf8');
  const observedAt = new Date(base.getTime() - 10);
  expect(await readDouCache(path, base)).toBeUndefined();
  await publishDouCache(path, body, observedAt, base, signal);
  const stored = await stat(path);
  expect(stored.mode & 0o777).toBe(0o600);
  expect(await readDouCache(path, new Date(base.getTime() - 1))).toBeUndefined();
  const hit = await readDouCache(path, new Date(base.getTime() + RSS_CACHE_TTL_MS - 1));
  expect(hit?.observedAt).toEqual(observedAt);
  expect(hit?.vacancies).toHaveLength(2);
  expect((await stat(path)).mtimeMs).toBe(stored.mtimeMs);
  expect(await readDouCache(path, new Date(base.getTime() + RSS_CACHE_TTL_MS))).toBeUndefined();
});

test('declines older publication and repairs a corrupt cache even with newer timestamps', async () => {
  const path = await temporaryCache();
  const body = await readFile('fixtures/rss/dou.xml', 'utf8');
  await publishDouCache(path, body, base, base, signal);
  const old = new Date(base.getTime() - 1);
  await publishDouCache(path, '<rss version="2.0"><channel/></rss>', old, base, signal);
  expect((await readDouCache(path, base))?.vacancies).toHaveLength(2);

  const stamp = base.getTime() + 100;
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      body: '<invalid',
      fetchedAt: stamp,
      observedAt: stamp,
    }),
  );
  expect(await readDouCache(path, new Date(stamp))).toBeUndefined();
  await publishDouCache(path, body, base, base, signal);
  expect((await readDouCache(path, base))?.vacancies).toHaveLength(2);
});

test('leaves the previous valid file intact when publication is aborted', async () => {
  const path = await temporaryCache();
  const body = await readFile('fixtures/rss/dou.xml', 'utf8');
  await publishDouCache(path, body, base, base, signal);
  const next = new Date(base.getTime() + 100);
  await expect(
    publishDouCache(path, '<rss version="2.0"><channel/></rss>', next, next, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect((await readDouCache(path, next))?.vacancies).toHaveLength(2);
});

test('replaces an invalid future-dated cache record with the current observation', async () => {
  const path = await temporaryCache();
  const body = await readFile('fixtures/rss/dou.xml', 'utf8');
  const future = new Date(base.getTime() + 60_000);
  await publishDouCache(path, '<rss version="2.0"><channel/></rss>', future, future, signal);
  expect(await readDouCache(path, base)).toBeUndefined();

  await publishDouCache(path, body, base, base, signal);
  expect((await readDouCache(path, base))?.observedAt).toEqual(base);
  expect((await readDouCache(path, base))?.vacancies).toHaveLength(2);
});
