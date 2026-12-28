import { readFileSync } from 'node:fs';
import { normalizeVacancyUrl } from '@job-scout/shared';
import { expect, test } from 'vitest';

import {
  InvalidRss,
  parseDouFeed,
  RSS_MAX_BYTES,
} from '../../../../apps/api/src/rss/parse-dou-feed';
import { isDouFixtureMode } from '../../../../apps/api/src/rss/rss-mode';

const fixture = readFileSync('fixtures/rss/dou.xml', 'utf8');
const item = '<item><title>Backend</title><link>/companies/example/vacancies/123/</link></item>';
const feed = (items: string) => '<rss version="2.0"><channel>' + items + '</channel></rss>';

test('normalizes and deduplicates all three DOU fixture observations', () => {
  const vacancies = parseDouFeed(fixture);
  expect(vacancies).toHaveLength(2);
  expect(vacancies).toMatchObject([
    {
      externalId: '99000000000000001',
      title: 'Backend — синтетическое совпадение DOU',
      url: 'https://jobs.dou.ua/companies/jobscout-fixture/vacancies/99000000000000001/',
      summary: 'Проверка технологии TypeScript.',
      publishedAt: new Date('2026-12-24T08:00:00.000Z'),
    },
    { externalId: '99000000000000002', publishedAt: null },
  ]);
});

test('keeps the first canonical observation, plain text, and a nullable invalid date', () => {
  const original = item.replace(
    '</item>',
    '<description><![CDATA[<p>A&nbsp;&amp; <strong>B</strong></p><script>hidden</script><div>C</div>]]></description>' +
      '<pubDate>31 Feb 2026 10:00:00 +0200</pubDate></item>',
  );
  expect(parseDouFeed(feed(original + item.replace('Backend', 'Duplicate')))).toMatchObject([
    { title: 'Backend', summary: 'A & B C', publishedAt: null },
  ]);
});

test.each([
  '<html/>',
  '<rss version="2.0"/>',
  '<rss version="1.0"><channel/></rss>',
  '<rss version="2.0"><channel/><channel/></rss>',
  feed('<item><title>Backend'),
  feed('<item><title>x</title><title>y</title></item>'),
  feed(item.repeat(101)),
  feed('<node>'.repeat(33) + '</node>'.repeat(33)),
  feed('a'.repeat(RSS_MAX_BYTES)),
  '<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///missing">]>' + feed('&x;'),
  feed(item.replace('/companies/example/', 'https://jobs.dou.ua.attacker.test/companies/example/')),
])('rejects invalid RSS or an unusable feed (%#)', (input) => {
  expect(() => parseDouFeed(input)).toThrow(InvalidRss);
});

test('accepts a structurally valid empty RSS feed and skips isolated invalid items', () => {
  expect(parseDouFeed(feed(''))).toEqual([]);
  expect(parseDouFeed(feed('<item><title> </title></item>' + item))).toHaveLength(1);
});

test('keeps the order and spelling of retained URL parameters, path and fragment', () => {
  const rules = { baseUrl: 'https://jobs.dou.ua/', trackingParameters: ['utm_source'] };
  const expected = 'https://jobs.dou.ua/Case/42/?id=A%20B&id=2&flag#anchor';
  expect(
    normalizeVacancyUrl(
      'HTTPS://JOBS.DOU.UA:443/Case/42/?id=A%20B&utm_source=x&id=2&flag#anchor',
      rules,
    ),
  ).toBe(expected);
  expect(normalizeVacancyUrl(expected, rules)).toBe(expected);
  expect(normalizeVacancyUrl('/Case/42', rules)).toBe('https://jobs.dou.ua/Case/42');
  for (const url of [
    'https://jobs.dou.ua@attacker.test/Case/42',
    'https://username@jobs.dou.ua/Case/42',
    'https://jobs.dou.ua:8080/Case/42',
    'https://other.invalid/Case/42',
    'javascript:alert(1)',
  ]) {
    expect(normalizeVacancyUrl(url, rules)).toBeUndefined();
  }
});

test('requires the exact opt-in in a local runtime', () => {
  expect(isDouFixtureMode({ NODE_ENV: 'development', RSS_SOURCE_MODE: 'dou_fixture' })).toBe(true);
  expect(isDouFixtureMode({ NODE_ENV: 'test', RSS_SOURCE_MODE: 'dou_fixture' })).toBe(true);
  expect(isDouFixtureMode({ NODE_ENV: 'production', RSS_SOURCE_MODE: 'dou_fixture' })).toBe(false);
  expect(isDouFixtureMode({ NODE_ENV: 'staging', RSS_SOURCE_MODE: 'dou_fixture' })).toBe(false);
  expect(isDouFixtureMode({ NODE_ENV: 'test', RSS_SOURCE_MODE: 'true' })).toBe(false);
  expect(isDouFixtureMode({ NODE_ENV: 'test' })).toBe(false);
});
