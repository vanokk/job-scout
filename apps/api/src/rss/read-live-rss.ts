import { InvalidRss, RSS_MAX_BYTES } from './parse-dou-feed';
import type { FixtureSource } from './rss-mode';

const urls: Record<FixtureSource, string> = {
  dou: 'https://jobs.dou.ua/vacancies/feeds/',
  djinni: 'https://djinni.co/jobs/rss/',
};

export async function readLiveRss(source: FixtureSource, signal: AbortSignal): Promise<string> {
  const response = await fetch(urls[source], {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
    redirect: 'error',
    signal,
  });
  const reader = response.body?.getReader();
  if (!reader) throw new InvalidRss();
  let finished = false;
  try {
    if (!response.ok) throw new Error('RSS request failed');
    if (
      !/^(?:application\/(?:rss\+xml|xml)|text\/xml)(?:\s*;|$)/i.test(
        response.headers.get('content-type') ?? '',
      )
    ) {
      throw new InvalidRss();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) {
        finished = true;
        break;
      }
      size += part.value.byteLength;
      if (size > RSS_MAX_BYTES) throw new InvalidRss();
      chunks.push(part.value);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
    } catch {
      throw new InvalidRss();
    }
  } finally {
    if (!finished) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
