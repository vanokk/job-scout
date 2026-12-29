import { createHash } from 'node:crypto';
import { normalizeSearchText, normalizeVacancyUrl } from '@job-scout/shared';
import { Parser } from 'htmlparser2';
import { SaxesParser } from 'saxes';

export const RSS_MAX_BYTES = 1024 * 1024;
const MAX_ITEMS = 100;
const MAX_DEPTH = 32;
const MAX_DESCRIPTION_HTML_BYTES = 64 * 1024;
const MAX_SUMMARY_LENGTH = 16_000;
const DOU_BASE_URL = 'https://jobs.dou.ua/';
const DJINNI_BASE_URL = 'https://djinni.co/';
const douItem = {
  baseUrl: DOU_BASE_URL,
  trackingParameters: ['utm_source'],
  pathname: /^\/companies\/[^/]+\/vacancies\/(\d{1,191})\/?$/,
};
const djinniItem = {
  baseUrl: DJINNI_BASE_URL,
  trackingParameters: [],
  pathname: /^\/jobs\/(\d{1,191})-[^/]+\/?$/,
};
const RSS_URL_ELEMENTS = new Set(['link', 'guid', 'url', 'comments']);
const URL_ATTRIBUTES = new Set(['href', 'src', 'url', 'action', 'formaction']);
const PRIVATE_QUERY_PARAMETERS = new Set([
  'accesstoken',
  'apikey',
  'auth',
  'authorization',
  'authtoken',
  'clientsecret',
  'idtoken',
  'password',
  'refreshtoken',
  'secret',
  'session',
  'sessionid',
  'sessiontoken',
  'sid',
  'signature',
  'token',
]);

type RssField = 'title' | 'link' | 'description' | 'pubDate';
type RssItem = Partial<Record<RssField, string>>;

export type RssVacancy = {
  externalId: string | null;
  url: string;
  urlHash: Buffer;
  title: string;
  summary: string | null;
  publishedAt: Date | null;
  contentHash: Buffer;
};

export type DouVacancy = RssVacancy;

export class InvalidRss extends Error {}

export function parseDouFeed(body: string): RssVacancy[] {
  return parseFeed(body, douItem);
}

export function parseDjinniFeed(body: string): RssVacancy[] {
  return parseFeed(body, djinniItem);
}

function parseFeed(body: string, rules: typeof douItem): RssVacancy[] {
  if (Buffer.byteLength(body) > RSS_MAX_BYTES) throw new InvalidRss();

  const items = readItems(body);
  const unique = new Map<string, RssVacancy>();
  for (const item of items) {
    const vacancy = normalizeItem(item, rules);
    if (vacancy && !unique.has(vacancy.url)) unique.set(vacancy.url, vacancy);
  }
  if (items.length && !unique.size) throw new InvalidRss();
  return [...unique.values()];
}

function readItems(body: string): RssItem[] {
  const reader = new SaxesParser();
  const stack: string[] = [];
  const items: RssItem[] = [];
  let channels = 0;
  let item: RssItem | undefined;
  let field: RssField | undefined;
  let urlText: string | undefined;

  reader.on('doctype', () => {
    throw new InvalidRss();
  });
  reader.on('error', () => {
    throw new InvalidRss();
  });
  reader.on('opentag', ({ name, attributes }) => {
    stack.push(name);
    const depth = stack.length;
    if (depth > MAX_DEPTH || (field && depth > 4) || urlText !== undefined) throw new InvalidRss();
    if (depth === 1 && (name !== 'rss' || attributes.version !== '2.0')) throw new InvalidRss();
    if (depth === 2 && name === 'channel' && ++channels > 1) throw new InvalidRss();
    if (name === 'item') {
      if (depth !== 3 || stack[1] !== 'channel' || items.length === MAX_ITEMS)
        throw new InvalidRss();
      item = {};
    }
    if (RSS_URL_ELEMENTS.has(name)) urlText = '';
    validateUrlAttributes(attributes);
    if (depth === 4 && item && isRssField(name)) {
      if (item[name] !== undefined) throw new InvalidRss();
      field = name;
      item[name] = '';
    }
  });
  const append = (value: string) => {
    if (item && field) item[field] += value;
    if (urlText !== undefined) urlText += value;
  };
  reader.on('text', append);
  reader.on('cdata', append);
  reader.on('closetag', () => {
    if (urlText !== undefined) {
      validatePublicUrl(urlText);
      urlText = undefined;
    }
    if (stack.length === 4) field = undefined;
    if (stack.length === 3 && item) {
      items.push(item);
      item = undefined;
    }
    stack.pop();
  });
  reader.write(body).close();
  if (channels !== 1) throw new InvalidRss();
  return items;
}

function isRssField(value: string): value is RssField {
  return value === 'title' || value === 'link' || value === 'description' || value === 'pubDate';
}

function normalizeItem(item: RssItem, rules: typeof douItem): RssVacancy | undefined {
  const summary = readSummary(item.description ?? '');
  const title = normalizeSearchText(item.title ?? '');
  const url = normalizeVacancyUrl(item.link?.trim() ?? '', rules);
  if (!title || title.length > 255 || !url) return;
  const externalId = rules.pathname.exec(new URL(url).pathname)?.[1];
  if (!externalId) return;

  const publishedAt = parsePublishedAt(item.pubDate?.trim() ?? '');
  const urlHash = sha256(url);
  const contentHash = sha256(JSON.stringify([url, title, summary, publishedAt]));
  return { externalId, url, title, summary, publishedAt, urlHash, contentHash };
}

function readSummary(html: string): string | null {
  if (Buffer.byteLength(html) > MAX_DESCRIPTION_HTML_BYTES) throw new InvalidRss();
  const chunks: string[] = [];
  const blockTags = new Set(['p', 'div', 'br', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'td', 'tr']);
  let hidden = 0;
  let depth = 0;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (++depth > MAX_DEPTH) throw new InvalidRss();
      validateUrlAttributes(attributes);
      if (name === 'script' || name === 'style') hidden += 1;
      if (blockTags.has(name)) chunks.push(' ');
    },
    onclosetag(name) {
      depth -= 1;
      if (name === 'script' || name === 'style') hidden = Math.max(0, hidden - 1);
      if (blockTags.has(name)) chunks.push(' ');
    },
    ontext(text) {
      if (!hidden) chunks.push(text);
    },
  });
  parser.end(html);
  return normalizeSearchText(chunks.join('')).slice(0, MAX_SUMMARY_LENGTH) || null;
}

function validateUrlAttributes(attributes: Record<string, string>): void {
  for (const [name, value] of Object.entries(attributes)) {
    if (URL_ATTRIBUTES.has(name.slice(name.lastIndexOf(':') + 1))) validatePublicUrl(value);
  }
}

function validatePublicUrl(input: string): void {
  const url = URL.parse(input.trim(), DOU_BASE_URL);
  if (url?.username || url?.password) throw new InvalidRss();
  // A malformed vacancy URL is still present in the raw feed that will be cached.
  const rawSearch = /\?[^#]*|#/.exec(input)?.[0];
  const parameters = url?.searchParams ?? new URLSearchParams(rawSearch);
  for (const name of parameters.keys()) {
    if (PRIVATE_QUERY_PARAMETERS.has(name.toLowerCase().replace(/[-_]/gu, ''))) {
      throw new InvalidRss();
    }
  }
}

function parsePublishedAt(value: string): Date | null {
  const parts =
    /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) (GMT|UTC|[+-]\d{4})$/i.exec(
      value,
    );
  if (!parts) return null;
  const [, day, month, year, hour, minute, second, zone] = parts;
  const datePrefix = [day, month, year, [hour, minute, second].join(':')].join(' ');
  const local = new Date(datePrefix + ' GMT');
  if (Number(year) < 1000 || local.getUTCDate() !== Number(day)) return null;
  if (zone.length === 5 && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(3)) > 59)) {
    return null;
  }
  const date = new Date(Date.parse(datePrefix + ' ' + zone));
  return date.getUTCFullYear() >= 1000 && date.getUTCFullYear() <= 9999 ? date : null;
}

export function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}
