import { afterEach, expect, test, vi } from 'vitest';

import { InvalidRss, RSS_MAX_BYTES } from '../../../../apps/api/src/rss/parse-dou-feed';
import { readLiveRss } from '../../../../apps/api/src/rss/read-live-rss';
import { localRssMode } from '../../../../apps/api/src/rss/rss-mode';

afterEach(() => vi.restoreAllMocks());

test('requires explicit local live mode', () => {
  expect(localRssMode({ RSS_SOURCE_MODE: 'live_rss', NODE_ENV: 'test' })).toBe('live_rss');
  expect(localRssMode({ RSS_SOURCE_MODE: 'live_rss', NODE_ENV: 'production' })).toBeUndefined();
  expect(localRssMode({})).toBeUndefined();
});

test.each([
  ['text/html', '<html>'],
  ['application/rss+xml', 'x'.repeat(RSS_MAX_BYTES + 1)],
  ['application/rss+xml', Uint8Array.of(0xff)],
] as const)('rejects invalid RSS content (%s)', async (contentType, body) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(body, { headers: { 'Content-Type': contentType } }),
  );
  await expect(readLiveRss('dou', new AbortController().signal)).rejects.toBeInstanceOf(InvalidRss);
});

test('rejects non-success HTTP responses for retry', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('unavailable', { status: 503 }));
  await expect(readLiveRss('djinni', new AbortController().signal)).rejects.toThrow(
    'RSS request failed',
  );
});
