import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  AuthUserSchema,
  SEARCH_PROFILE_OWNER_HEADER,
  SearchProfileResponseSchema,
} from '@job-scout/shared';
import type { Pool } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { AppModule } from '../../../apps/api/src/app.module';
import { DatabaseService } from '../../../apps/api/src/database/database.service';
import { createSearchProfileSnapshot } from '../../../apps/api/src/search-profile/search-profile-snapshot';
import { SearchProfileService } from '../../../apps/api/src/search-profile/search-profile.service';

const allowedOrigin = 'http://127.0.0.1:3100';
const password = 'search-profile-test-password';
const emptyCriteria = { role: '', requiredTechnologies: [], excludedKeywords: [] };
const createdUsers: string[] = [];
let app: INestApplication;
let pool: Pool;
let base: string;

type Session = { id: string; email: string; cookie: string };

beforeAll(async () => {
  vi.stubEnv('AUTH_ALLOWED_ORIGIN', allowedOrigin);
  vi.stubEnv('NODE_ENV', 'test');
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  pool = app.get(DatabaseService).pool;
});

afterAll(async () => {
  try {
    for (const id of createdUsers) {
      await pool.execute('DELETE FROM search_profiles WHERE user_id = ?', [id]);
      await pool.execute('DELETE FROM users WHERE id = ?', [id]);
    }
  } finally {
    await app?.close();
    vi.unstubAllEnvs();
  }
});

test('validates writes and isolates profiles by the current authenticated session', async () => {
  const owner = await register();
  const other = await register();
  expect((await request()).status).toBe(401);
  await expectProfile(await request(owner), null);
  const criteria = { ...emptyCriteria, role: 'Backend Engineer' };
  const initial = await expectProfile(await request(owner, criteria), {
    criteria,
    enabledSources: ['dou'],
  });
  await expectProfile(await request(other), null);
  expect(
    (await request(other, undefined, { [SEARCH_PROFILE_OWNER_HEADER]: owner.id })).status,
  ).toBe(409);
  expect((await request(other, criteria, { [SEARCH_PROFILE_OWNER_HEADER]: owner.id })).status).toBe(
    409,
  );
  expect((await request(owner, { ...criteria, userId: other.id })).status).toBe(400);
  expect((await request(owner, '')).status).toBe(400);
  expect((await request(owner, {})).status).toBe(400);
  expect((await request(owner, { role: 'Changed', requiredTechnologies: [] })).status).toBe(400);
  expect((await request(owner, criteria, { Origin: 'https://other.example.test' })).status).toBe(
    403,
  );
  expect((await request(owner, criteria, { Origin: '' })).status).toBe(403);
  expect((await request(owner, criteria, { 'Content-Type': 'text/plain' })).status).toBe(415);
  await expectProfile(await request(owner), initial);
  await expectProfile(await request(other), null);

  const logout = await authRequest('logout', {}, owner.cookie);
  expect(logout.status).toBe(204);
  expect((await request(owner)).status).toBe(401);
  expect((await request(owner, criteria)).status).toBe(401);
});

test('serializes competing first saves across two sessions and snapshots the saved criteria', async () => {
  const firstSession = await register();
  const login = await authRequest('login', { email: firstSession.email, password });
  expect(login.status).toBe(200);
  const secondSession = { ...firstSession, cookie: sessionCookie(login) };
  const other = await register();
  const firstCriteria = {
    role: 'Backend',
    requiredTechnologies: ['Java'],
    excludedKeywords: ['Part time'],
  };
  const secondCriteria = {
    role: 'Frontend',
    requiredTechnologies: ['TypeScript'],
    excludedKeywords: [],
  };
  const thirdCriteria = { role: 'QA', requiredTechnologies: [], excludedKeywords: [] };
  const [first, second, unrelated] = await Promise.all([
    request(firstSession, firstCriteria),
    request(secondSession, secondCriteria),
    request(other, thirdCriteria),
  ]);
  const firstProfile = await expectProfile(first, { criteria: firstCriteria });
  const secondProfile = await expectProfile(second, { criteria: secondCriteria });
  expect(firstProfile?.id).toBe(secondProfile?.id);
  await expectProfile(unrelated, { criteria: thirdCriteria });
  const [count] = await pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) AS count FROM search_profiles WHERE user_id = ? AND archived_at IS NULL',
    [firstSession.id],
  );
  expect(count[0]?.count).toBe('1');

  const saved = await expectProfile(await request(firstSession, firstCriteria), {
    criteria: firstCriteria,
  });
  if (!saved) throw new Error('Expected a saved profile to snapshot');
  const snapshot = createSearchProfileSnapshot(saved);
  await expectProfile(await request(firstSession, emptyCriteria), {
    id: saved.id,
    criteria: emptyCriteria,
    enabledSources: ['dou'],
  });
  expect(snapshot).toEqual({
    version: 1,
    criteria: firstCriteria,
    sources: ['dou'],
    globalExclusions: { excludedCompanies: [] },
  });
  await expectProfile(await request(other), { criteria: thirdCriteria });
});

test('edits the earliest active profile and leaves archived and additional profiles intact', async () => {
  const owner = await register();
  const archiveDate = new Date('2026-01-01T00:00:00Z');
  const fixtures = [
    { role: 'Archived profile', archivedAt: archiveDate },
    { role: 'First active profile', archivedAt: null },
    { role: 'Second active profile', archivedAt: null },
  ];
  for (const { role, archivedAt } of fixtures) {
    await pool.execute(
      `INSERT INTO search_profiles (user_id, name, role, archived_at, enabled_sources, levels,
        required_technologies, excluded_technologies, required_keywords, excluded_keywords, work_formats, regions)
       VALUES (?, 'Fixture', ?, ?, JSON_ARRAY('djinni'), JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(),
        JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY(), JSON_ARRAY())`,
      [owner.id, role, archivedAt],
    );
  }
  const firstActive = await expectProfile(await request(owner), {
    criteria: { role: 'First active profile' },
    enabledSources: ['djinni'],
  });
  const replacement = { ...emptyCriteria, role: 'Updated profile' };
  await expectProfile(await request(owner, replacement), {
    id: firstActive?.id,
    criteria: replacement,
    enabledSources: ['djinni'],
  });
  const [profiles] = await pool.execute<RowDataPacket[]>(
    'SELECT role, archived_at FROM search_profiles WHERE user_id = ? ORDER BY id',
    [owner.id],
  );
  expect(profiles).toEqual([
    { role: 'Archived profile', archived_at: archiveDate },
    { role: 'Updated profile', archived_at: null },
    { role: 'Second active profile', archived_at: null },
  ]);
});

test('rolls back a profile insert if saving fails before commit', async () => {
  const owner = await register();
  const criteria = { ...emptyCriteria, role: 'Backend' };
  const service = app.get(SearchProfileService);
  const save = service.save.bind(service);
  const stub = vi.spyOn(service, 'save').mockImplementationOnce(async (...args) => {
    await save(...args);
    throw new Error('Failure before profile transaction commit');
  });
  try {
    expect((await request(owner, criteria)).status).toBe(500);
    await expectProfile(await request(owner), null);
  } finally {
    stub.mockRestore();
  }
  await expectProfile(await request(owner, criteria), { criteria });
});

async function register(): Promise<Session> {
  const email = `search-${randomUUID()}@example.test`;
  const registration = await authRequest('register', {
    email,
    password,
    fullName: 'Профиль поиска',
  });
  expect(registration.status).toBe(201);
  const { user: input } = await registration.json();
  const user = AuthUserSchema.parse(input);
  createdUsers.push(user.id);
  return { ...user, cookie: sessionCookie(registration) };
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Expected a session cookie');
  return cookie;
}

function authRequest(action: string, data: object, cookie = '') {
  return fetch(`${base}/auth/${action}`, {
    method: 'POST',
    headers: { Origin: allowedOrigin, 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(data),
  });
}

function request(session?: Session, data?: object | '', headers?: Record<string, string>) {
  const isWrite = data !== undefined;
  return fetch(`${base}/search-profile`, {
    method: isWrite ? 'PUT' : 'GET',
    headers: {
      ...(session && { Cookie: session.cookie, [SEARCH_PROFILE_OWNER_HEADER]: session.id }),
      ...(isWrite && { Origin: allowedOrigin, 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: data === '' ? data : JSON.stringify(data),
  });
}

async function expectProfile(response: Response, expected: object | null) {
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const { profile } = SearchProfileResponseSchema.parse(await response.json());
  if (expected === null) expect(profile).toBeNull();
  else expect(profile).toMatchObject(expected);
  return profile;
}
