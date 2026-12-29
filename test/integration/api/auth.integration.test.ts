import { NestFactory } from '@nestjs/core';
import {
  AuthUserSchema,
  LOCAL_INBOX_KEY_HEADER,
  SEARCH_PROFILE_OWNER_HEADER,
} from '@job-scout/shared';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { createPool } from 'mysql2/promise';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { hashOpaqueToken, hashPassword } from '../../../apps/api/src/auth/auth-crypto';
import {
  LocalEmailAdapter,
  PASSWORD_RESET_SUBJECT,
} from '../../../apps/api/src/auth/local-email.adapter';
import { AppModule } from '../../../apps/api/src/app.module';
import { DatabaseService } from '../../../apps/api/src/database/database.service';

const databaseHost = requiredValue('DB_TEST_HOST');
if (!['127.0.0.1', '::1', 'localhost'].includes(databaseHost)) {
  throw new Error('DB_TEST_HOST must point to this machine');
}
const databaseOptions = {
  host: databaseHost,
  port: Number(requiredValue('DB_TEST_PORT')),
  user: requiredValue('DB_TEST_USER'),
  password: process.env.DB_TEST_PASSWORD ?? '',
  database: testDatabaseName(),
  charset: 'utf8mb4',
  timezone: 'Z' as const,
  supportBigNumbers: true,
  bigNumberStrings: true,
};

let app: INestApplication;
let origin: string;
let emailAdapter: LocalEmailAdapter;
const createdEmails: string[] = [];
const allowedOrigin = 'http://127.0.0.1:3100';
const inboxKey = randomBytes(32).toString('hex');
const fullName = 'Олена Коваль';

describe('email/password authentication API', () => {
  beforeAll(async () => {
    vi.stubEnv('AUTH_ALLOWED_ORIGIN', allowedOrigin);
    vi.stubEnv('AUTH_LOCAL_INBOX', 'true');
    vi.stubEnv('AUTH_LOCAL_INBOX_KEY', inboxKey);
    vi.stubEnv('NODE_ENV', 'development');
    const schemaPool = createPool(databaseOptions);
    try {
      await expectAuthSchema(schemaPool);
    } finally {
      await schemaPool.end();
    }

    app = await NestFactory.create(AppModule, { logger: false });
    const openApiConfig = new DocumentBuilder()
      .setTitle('JobScout API')
      .setVersion('0.1.0')
      .addCookieAuth('job_scout_session', { type: 'apiKey', in: 'cookie' }, 'session')
      .build();
    SwaggerModule.setup('openapi', app, SwaggerModule.createDocument(app, openApiConfig), {
      jsonDocumentUrl: 'openapi.json',
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as { port: number };
    origin = `http://127.0.0.1:${address.port}`;
    emailAdapter = app.get(LocalEmailAdapter);

    const openApi = (await fetch(`${origin}/openapi.json`).then((response) => response.json())) as {
      paths?: Record<string, unknown>;
      components?: { securitySchemes?: Record<string, unknown> };
    };
    expect(Object.keys(openApi.paths ?? {}).sort()).toEqual([
      '/auth/delete-account',
      '/auth/login',
      '/auth/logout',
      '/auth/password-reset/confirm',
      '/auth/password-reset/request',
      '/auth/register',
      '/auth/session',
      '/health',
      '/scan-jobs',
      '/search-profile',
      '/search-results',
      '/search-results/{vacancyId}/tracking',
    ]);
    expect(openApi.components?.securitySchemes).toHaveProperty('session');
  });

  afterAll(async () => {
    for (const email of createdEmails) await cleanupUser(email);
    await app?.close();
    vi.unstubAllEnvs();
  });

  test('registers with a session, logs out, resets with one-use tokens and revokes sessions', async () => {
    const email = `auth-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const initialPassword = 'initial-password-123';
    const newPassword = 'updated-password-456';

    const send = vi.spyOn(emailAdapter, 'send');
    const registration = await registerAccount(
      ` ${email.toUpperCase()} `,
      initialPassword,
      ` ${fullName} `,
    );
    expect(registration.status).toBe(201);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
    const { user } = await registration.json();
    expect(user).toEqual({ email, id: expect.any(String) });
    const [users] = await app.get(DatabaseService).pool.execute<RowDataPacket[]>(
      `SELECT full_name, email_verified_at,
              (SELECT COUNT(*) FROM auth_tokens WHERE user_id = users.id) AS token_count
       FROM users WHERE id = ?`,
      [user.id],
    );
    // The base API uses this timestamp for login and to reject credential replacement.
    expect(users[0]).toMatchObject({
      full_name: fullName,
      email_verified_at: expect.any(Date),
      token_count: '0',
    });
    const replacementPassword = 'replacement-password-789';
    const duplicate = await registerAccount(email, replacementPassword);
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ message: 'email_unavailable' });
    expect(duplicate.headers.has('set-cookie')).toBe(false);
    expect(
      (await request('POST', '/auth/login', { email, password: replacementPassword })).status,
    ).toBe(401);
    expect(
      (await request('POST', '/auth/login', { email, password: initialPassword })).status,
    ).toBe(200);
    expect(registration.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(registration.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
    expect(registration.headers.get('set-cookie')).toMatch(/Path=\//i);
    expect(registration.headers.get('set-cookie')).not.toMatch(/;\s*(Domain|Secure)([=;]|$)/i);
    expect(registration.headers.get('cache-control')).toBe('no-store');
    const firstCookie = cookieValue(registration);
    expect(firstCookie).toBeTruthy();
    const initialSession = await request('GET', '/auth/session', undefined, firstCookie);
    expect(initialSession.status).toBe(200);
    expect(await initialSession.json()).toEqual(user);

    const secureOrigin = 'https://jobscout.example.test';
    let secondCookie: string | undefined;
    try {
      vi.stubEnv('AUTH_ALLOWED_ORIGIN', secureOrigin);
      const secondLogin = await request(
        'POST',
        '/auth/login',
        { email, password: initialPassword },
        undefined,
        secureOrigin,
      );
      expect(secondLogin.headers.get('set-cookie')).toMatch(/;\s*Secure(?=;|$)/i);
      secondCookie = cookieValue(secondLogin);
      expect(secondCookie).toBeTruthy();
    } finally {
      vi.stubEnv('AUTH_ALLOWED_ORIGIN', allowedOrigin);
    }

    const blockedLogout = await request('POST', '/auth/logout', undefined, firstCookie, null);
    expect(blockedLogout.status).toBe(403);
    expect((await request('GET', '/auth/session', undefined, firstCookie)).status).toBe(200);
    const logout = await request('POST', '/auth/logout', undefined, firstCookie);
    expect(logout.status).toBe(204);
    expect(logout.headers.get('set-cookie')).toMatch(/job_scout_session=;/);
    expect((await request('GET', '/auth/session', undefined, firstCookie)).status).toBe(401);

    expect((await request('GET', '/auth/session', undefined, secondCookie)).status).toBe(200);
    const thirdLogin = await request('POST', '/auth/login', { email, password: initialPassword });
    const thirdCookie = cookieValue(thirdLogin);
    expect(thirdCookie).toBeTruthy();
    const otherEmail = `other-${email}`;
    createdEmails.push(otherEmail);
    const otherRegistration = await registerAccount(otherEmail, initialPassword);
    expect(otherRegistration.status).toBe(201);
    const otherCookie = cookieValue(otherRegistration);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    const resetTokenA = await localResetToken(email);
    const resetTokenB = emailAdapter.takeLatest(email, PASSWORD_RESET_SUBJECT)?.token;
    expect(resetTokenA).toBeTruthy();
    expect(resetTokenB).toBeTruthy();

    const resetResults = await Promise.all([
      request('POST', '/auth/password-reset/confirm', {
        token: resetTokenA,
        password: newPassword,
      }),
      request('POST', '/auth/password-reset/confirm', {
        token: resetTokenB,
        password: newPassword,
      }),
    ]);
    expect(resetResults.map((result) => result.status).sort()).toEqual([200, 400]);
    expect((await request('GET', '/auth/session', undefined, secondCookie)).status).toBe(401);
    expect((await request('GET', '/auth/session', undefined, thirdCookie)).status).toBe(401);
    const otherSession = await request('GET', '/auth/session', undefined, otherCookie);
    expect(otherSession.status).toBe(200);
    expect(await otherSession.json()).toMatchObject({ email: otherEmail });
    expect(
      (await request('POST', '/auth/login', { email, password: initialPassword })).status,
    ).toBe(401);
    expect((await request('POST', '/auth/login', { email, password: newPassword })).status).toBe(
      200,
    );

    const knownAccountResponse = await request('POST', '/auth/password-reset/request', { email });
    const unknownAccountResponse = await request('POST', '/auth/password-reset/request', {
      email: `missing-${email}`,
    });
    expect(await knownAccountResponse.json()).toEqual(await unknownAccountResponse.json());
  });

  test('deletes only the confirmed account and invalidates all its auth objects', async () => {
    const email = `delete-${randomBytes(8).toString('hex')}@example.test`;
    const otherEmail = `other-${email}`;
    createdEmails.push(email, otherEmail);
    const password = ' deletion-password-123 ';
    const registration = await registerAccount(email, password);
    const otherRegistration = await registerAccount(otherEmail, password);
    expect(registration.status).toBe(201);
    expect(otherRegistration.status).toBe(201);
    const user = AuthUserSchema.parse((await registration.json()).user);
    const ownerHeaders = { [SEARCH_PROFILE_OWNER_HEADER]: user.id };
    const cookie = cookieValue(registration);
    const otherCookie = cookieValue(otherRegistration);
    const login = await request('POST', '/auth/login', { email, password });
    expect(login.status).toBe(200);
    const secondCookie = cookieValue(login);
    expect(cookie).toBeTruthy();
    expect(otherCookie).toBeTruthy();
    expect(secondCookie).toBeTruthy();
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    const resetToken = await localResetToken(email);

    const path = '/auth/delete-account';
    const validBody = { password };
    const deniedRequests = [
      request('POST', path, validBody, cookie, null, ownerHeaders),
      request('POST', path, validBody, cookie, 'https://other.example.test', ownerHeaders),
      request('POST', path, validBody, cookie, allowedOrigin, {
        ...ownerHeaders,
        'content-type': 'text/plain',
      }),
      request('POST', path, { ...validBody, id: user.id }, cookie, allowedOrigin, ownerHeaders),
      request('POST', path, { password: 123 }, cookie, allowedOrigin, ownerHeaders),
      request('POST', path, validBody, undefined, allowedOrigin, ownerHeaders),
      request('POST', path, validBody, cookie),
      request('POST', path, validBody, otherCookie, allowedOrigin, ownerHeaders),
      request('POST', path, { password: password.trim() }, cookie, allowedOrigin, ownerHeaders),
    ];
    const responses = await Promise.all(deniedRequests);
    expect(responses.map((response) => response.status)).toEqual([
      403, 403, 415, 400, 400, 401, 409, 409, 401,
    ]);
    expect(responses.every((response) => !response.headers.has('set-cookie'))).toBe(true);
    expect(await responses[5]?.json()).toMatchObject({ message: 'session_expired' });
    expect(await responses[6]?.json()).toMatchObject({ message: 'session_changed' });
    expect(await responses[7]?.json()).toMatchObject({ message: 'session_changed' });
    expect(await responses[8]?.json()).toMatchObject({ message: 'invalid_credentials' });
    expect((await request('GET', '/auth/session', undefined, cookie)).status).toBe(200);

    const deleted = await request('POST', path, validBody, cookie, allowedOrigin, ownerHeaders);
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    expect(deleted.headers.get('cache-control')).toBe('no-store');
    expect(deleted.headers.has('set-cookie')).toBe(false);
    const replay = await request('POST', path, validBody, cookie, allowedOrigin, ownerHeaders);
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ message: 'session_expired' });

    for (const expiredCookie of [cookie, secondCookie]) {
      expect((await request('GET', '/auth/session', undefined, expiredCookie)).status).toBe(401);
    }
    expect((await request('POST', '/auth/login', { email, password })).status).toBe(401);
    const reset = await request('POST', '/auth/password-reset/confirm', {
      token: resetToken,
      password: 'replacement-password-456',
    });
    expect(reset.status).toBe(400);
    expect(await reset.json()).toMatchObject({ message: 'invalid_token' });

    const [remaining] = await app.get(DatabaseService).pool.execute<RowDataPacket[]>(
      `SELECT (SELECT COUNT(*) FROM users WHERE id = ?) AS users,
              (SELECT COUNT(*) FROM user_sessions WHERE user_id = ?) AS sessions,
              (SELECT COUNT(*) FROM auth_tokens WHERE user_id = ?) AS tokens`,
      [user.id, user.id, user.id],
    );
    expect(remaining[0]).toEqual({ users: '0', sessions: '0', tokens: '0' });
    const otherSession = await request('GET', '/auth/session', undefined, otherCookie);
    expect(otherSession.status).toBe(200);
    expect(await otherSession.json()).toMatchObject({ email: otherEmail });
  });

  test('rate limits repeated account deletion attempts for the same session', async () => {
    const email = `limit-delete-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const registration = await registerAccount(email, 'deletion-password-123');
    expect(registration.status).toBe(201);
    const user = AuthUserSchema.parse((await registration.json()).user);
    const headers = { [SEARCH_PROFILE_OWNER_HEADER]: user.id };
    const cookie = cookieValue(registration);
    expect(cookie).toBeTruthy();
    const path = '/auth/delete-account';
    const wrongPassword = { password: 'incorrect-password' };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(
        (await request('POST', path, wrongPassword, cookie, allowedOrigin, headers)).status,
      ).toBe(401);
    }
    const throttled = await request(
      'POST',
      path,
      { ...wrongPassword, email },
      cookie,
      allowedOrigin,
      { [SEARCH_PROFILE_OWNER_HEADER]: '42' },
    );
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(throttled.headers.get('cache-control')).toBe('no-store');
    expect(await throttled.json()).toMatchObject({ message: 'too_many_attempts' });
    expect((await request('GET', '/auth/session', undefined, cookie)).status).toBe(200);
  });

  test('registers distinct emails concurrently with independent sessions', async () => {
    const prefix = randomBytes(8).toString('hex');
    const emails = Array.from(
      { length: 5 },
      (_, index) => `parallel-${prefix}-${index}@example.test`,
    );
    createdEmails.push(...emails);
    const password = 'parallel-password-123';

    const replies = await Promise.all(emails.map((email) => registerAccount(email, password)));
    for (const [index, response] of replies.entries()) {
      expect(response.status).toBe(201);
      const session = await request('GET', '/auth/session', undefined, cookieValue(response));
      expect(session.status).toBe(200);
      expect(await session.json()).toMatchObject({ email: emails[index] });
    }
  });

  test('rejects invalid names and a confirmation field before creating an account', async () => {
    const email = `invalid-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const credentials = { email, password: 'registration-password-123' };
    for (const data of [
      credentials,
      { ...credentials, fullName: '  ' },
      { ...credentials, fullName: 'а'.repeat(121) },
      { ...credentials, fullName, confirmPassword: credentials.password },
    ]) {
      const response = await request('POST', '/auth/register', data);
      expect(response.status).toBe(400);
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    const [rows] = await app
      .get(DatabaseService)
      .pool.execute<RowDataPacket[]>('SELECT id FROM users WHERE email = ?', [email]);
    expect(rows).toHaveLength(0);
  });

  test('allows one concurrent registration for an email and preserves the winning credentials', async () => {
    const email = `duplicate-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const passwords = ['candidate-password-123', 'candidate-password-456'];
    const replies = await Promise.all(
      passwords.map((password) => registerAccount(email, password)),
    );
    expect(replies.map((response) => response.status).sort()).toEqual([201, 409]);

    for (const [index, response] of replies.entries()) {
      const created = response.status === 201;
      expect(response.headers.has('set-cookie')).toBe(created);
      if (!created) expect(await response.json()).toMatchObject({ message: 'email_unavailable' });
      const login = await request('POST', '/auth/login', { email, password: passwords[index] });
      expect(login.status).toBe(created ? 200 : 401);
    }
  });

  test('preserves a legacy pending account and rejects its old verification token', async () => {
    const email = `legacy-pending-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const password = 'legacy-pending-password';
    const passwordHash = await hashPassword(password);
    const pool = app.get(DatabaseService).pool;
    const [user] = await pool.execute<ResultSetHeader>(
      'INSERT INTO users (email, password_hash) VALUES (?, ?)',
      [email, passwordHash],
    );
    const legacyToken = randomBytes(32).toString('base64url');
    await pool.execute(
      `INSERT INTO auth_tokens (user_id, type, token_hash, expires_at)
       VALUES (?, 'email_verification', ?, UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)`,
      [user.insertId, hashOpaqueToken(legacyToken)],
    );

    const duplicate = await registerAccount(email, 'replacement-password');
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ message: 'email_unavailable' });
    expect(duplicate.headers.has('set-cookie')).toBe(false);
    expect((await request('POST', '/auth/login', { email, password })).status).toBe(401);
    expect(
      (await request('POST', '/auth/verify-email', { token: legacyToken, password })).status,
    ).toBe(404);
    expect(
      (await request('POST', '/auth/password-reset/confirm', { token: legacyToken, password }))
        .status,
    ).toBe(400);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    expect((await requestLocalEmail(email, inboxKey)).status).toBe(404);
    expect(
      (
        await request(
          'POST',
          '/auth/local-email',
          { email, kind: 'verification' },
          undefined,
          allowedOrigin,
          { [LOCAL_INBOX_KEY_HEADER]: inboxKey },
        )
      ).status,
    ).toBe(400);

    const [users] = await pool.execute<RowDataPacket[]>(
      `SELECT full_name, password_hash, email_verified_at,
              (SELECT COUNT(*) FROM user_sessions WHERE user_id = users.id) AS session_count,
              (SELECT COUNT(*) FROM auth_tokens WHERE user_id = users.id) AS token_count
       FROM users WHERE id = ?`,
      [user.insertId],
    );
    expect(users[0]).toMatchObject({
      full_name: null,
      password_hash: passwordHash,
      email_verified_at: null,
      session_count: '0',
      token_count: '1',
    });
  });

  test('keeps login and password reset available for a legacy verified account', async () => {
    const email = `legacy-verified-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const password = 'legacy-verified-password';
    await app
      .get(DatabaseService)
      .pool.execute(
        'INSERT INTO users (email, password_hash, email_verified_at) VALUES (?, ?, UTC_TIMESTAMP(3))',
        [email, await hashPassword(password)],
      );
    const duplicate = await registerAccount(email, 'replacement-password');
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ message: 'email_unavailable' });

    const login = await request('POST', '/auth/login', { email, password });
    expect(login.status).toBe(200);
    expect((await request('GET', '/auth/session', undefined, cookieValue(login))).status).toBe(200);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    const token = await localResetToken(email);
    const newPassword = 'updated-legacy-password';
    expect(
      (await request('POST', '/auth/password-reset/confirm', { token, password: newPassword }))
        .status,
    ).toBe(200);
    expect((await request('GET', '/auth/session', undefined, cookieValue(login))).status).toBe(401);
    expect((await request('POST', '/auth/login', { email, password: newPassword })).status).toBe(
      200,
    );
  });

  test.each([
    { code: 'ER_LOCK_DEADLOCK', failures: 1, attempts: 2, status: 201 },
    { code: 'ER_LOCK_WAIT_TIMEOUT', failures: 1, attempts: 2, status: 201 },
    { code: 'ER_LOCK_DEADLOCK', failures: 3, attempts: 3, status: 500 },
    { code: 'PROTOCOL_CONNECTION_LOST', failures: 1, attempts: 1, status: 500 },
  ])('handles $code after $failures failed registration commits', async (scenario) => {
    const email = `retry-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const password = 'retry-password-123';
    const pool = app.get(DatabaseService).pool;
    const getConnection = pool.getConnection.bind(pool);
    const checkout = vi.spyOn(pool, 'getConnection').mockImplementation(async () => {
      const connection = await getConnection();
      if (checkout.mock.calls.length <= scenario.failures) {
        // The real transaction has already inserted its user and session when this fails.
        vi.spyOn(connection, 'commit').mockRejectedValueOnce(
          Object.assign(new Error('Simulated registration commit failure'), {
            code: scenario.code,
          }),
        );
      }
      return connection;
    });
    const send = vi.spyOn(emailAdapter, 'send');
    try {
      const response = await registerAccount(email, password);
      expect(response.status).toBe(scenario.status);
      expect(checkout).toHaveBeenCalledTimes(scenario.attempts);
      expect(send).not.toHaveBeenCalled();
      expect(response.headers.has('set-cookie')).toBe(scenario.status === 201);
    } finally {
      checkout.mockRestore();
      send.mockRestore();
    }

    if (scenario.status === 201) {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT COUNT(*) AS session_count FROM user_sessions JOIN users ON users.id = user_id WHERE email = ?',
        [email],
      );
      expect(rows[0]?.session_count).toBe('1');
    } else {
      const [rows] = await pool.execute<RowDataPacket[]>('SELECT id FROM users WHERE email = ?', [
        email,
      ]);
      expect(rows).toHaveLength(0);
    }
  });

  test('rejects unauthorized origins and throttles a sequence of auth attempts', async () => {
    const data = { email: 'unused@example.test' };
    for (const badOrigin of [
      null,
      'null',
      'http://127.0.0.1:3101',
      `${allowedOrigin}.example.test`,
    ]) {
      expect((await request('POST', '/auth/register', data, undefined, badOrigin)).status).toBe(
        403,
      );
    }

    const replies = await Promise.all(
      Array.from({ length: 11 }, () => request('POST', '/auth/register', data)),
    );
    expect(replies.some((reply) => reply.status === 400)).toBe(true);
    const throttled = replies.find((reply) => reply.status === 429);
    expect(Number(throttled?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(throttled?.headers.get('cache-control')).toBe('no-store');
    expect(
      (await request('POST', '/auth/register', { email: '  UNUSED@EXAMPLE.TEST  ' })).status,
    ).toBe(429);
    expect(
      (await request('POST', '/auth/register', { email: 'another@example.test' })).status,
    ).toBe(400);
  });

  test('only reads pending local email with the dev opt-in and matching key', async () => {
    const email = `inbox-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const password = 'inbox-password-123';
    expect((await registerAccount(email, password)).status).toBe(201);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);

    async function expectInboxDenied(key?: string) {
      const response = await requestLocalEmail(email, key);
      expect(response.status).toBe(404);
      expect(await response.json()).not.toHaveProperty('token');
    }

    try {
      vi.stubEnv('AUTH_LOCAL_INBOX', 'false');
      await expectInboxDenied(inboxKey);
      vi.stubEnv('AUTH_LOCAL_INBOX', 'true');
      await expectInboxDenied();
      await expectInboxDenied(randomBytes(32).toString('hex'));
      vi.stubEnv('AUTH_LOCAL_INBOX_KEY', undefined);
      await expectInboxDenied(inboxKey);
      vi.stubEnv('AUTH_LOCAL_INBOX_KEY', inboxKey);
      vi.stubEnv('NODE_ENV', 'test');
      await expectInboxDenied(inboxKey);
    } finally {
      vi.stubEnv('AUTH_LOCAL_INBOX', 'true');
      vi.stubEnv('AUTH_LOCAL_INBOX_KEY', inboxKey);
      vi.stubEnv('NODE_ENV', 'development');
    }

    await localResetToken(email);
    await expectInboxDenied(inboxKey);
  });
});

function requestLocalEmail(email: string, key?: string) {
  const headers = key === undefined ? undefined : { [LOCAL_INBOX_KEY_HEADER]: key };
  return request(
    'POST',
    '/auth/local-email',
    { email, kind: 'reset' },
    undefined,
    allowedOrigin,
    headers,
  );
}

async function localResetToken(email: string): Promise<string> {
  const response = await requestLocalEmail(email, inboxKey);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body: unknown = await response.json();
  if (
    typeof body !== 'object' ||
    body === null ||
    !('token' in body) ||
    typeof body.token !== 'string'
  ) {
    throw new Error('Local email code missing');
  }
  return body.token;
}

function registerAccount(email: string, password: string, name = fullName) {
  return request('POST', '/auth/register', { email, password, fullName: name });
}

async function request(
  method: string,
  path: string,
  body?: unknown,
  sessionToken?: string,
  requestOrigin: string | null = allowedOrigin,
  headers?: Record<string, string>,
): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(method === 'POST' && requestOrigin !== null ? { origin: requestOrigin } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(sessionToken ? { cookie: `job_scout_session=${sessionToken}` } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function cookieValue(response: Response): string | undefined {
  const cookie = response.headers.get('set-cookie');
  const match = cookie?.match(/job_scout_session=([^;]+)/);
  return match?.[1];
}

async function cleanupUser(email: string): Promise<void> {
  await app.get(DatabaseService).pool.execute('DELETE FROM users WHERE email = ?', [email]);
}

async function expectAuthSchema(pool: ReturnType<typeof createPool>): Promise<void> {
  const expectedColumns: Record<string, Array<[string, string, string, string]>> = {
    users: [
      ['id', 'bigint(20) unsigned', 'NO', 'auto_increment'],
      ['email', 'varchar(254)', 'NO', ''],
      ['password_hash', 'varchar(255)', 'YES', ''],
      ['email_verified_at', 'datetime(3)', 'YES', ''],
      ['created_at', 'datetime(3)', 'NO', ''],
      ['updated_at', 'datetime(3)', 'NO', 'on update current_timestamp(3)'],
      ['full_name', 'varchar(120)', 'YES', ''],
    ],
    auth_tokens: [
      ['id', 'bigint(20) unsigned', 'NO', 'auto_increment'],
      ['user_id', 'bigint(20) unsigned', 'NO', ''],
      ['type', "enum('email_verification','password_reset')", 'NO', ''],
      ['token_hash', 'binary(32)', 'NO', ''],
      ['expires_at', 'datetime(3)', 'NO', ''],
      ['consumed_at', 'datetime(3)', 'YES', ''],
      ['created_at', 'datetime(3)', 'NO', ''],
    ],
    user_sessions: [
      ['id', 'bigint(20) unsigned', 'NO', 'auto_increment'],
      ['user_id', 'bigint(20) unsigned', 'NO', ''],
      ['token_hash', 'binary(32)', 'NO', ''],
      ['expires_at', 'datetime(3)', 'NO', ''],
      ['revoked_at', 'datetime(3)', 'YES', ''],
      ['last_seen_at', 'datetime(3)', 'NO', ''],
      ['created_at', 'datetime(3)', 'NO', ''],
    ],
  };

  for (const [tableName, expected] of Object.entries(expectedColumns)) {
    const [rows] = await pool.execute<
      (RowDataPacket & {
        column_name: string;
        column_type: string;
        is_nullable: string;
        extra: string;
      })[]
    >(
      `SELECT COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type,
              IS_NULLABLE AS is_nullable, EXTRA AS extra FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [databaseOptions.database, tableName],
    );
    expect(
      rows.map((row) => [
        row.column_name,
        row.column_type.toLowerCase(),
        row.is_nullable,
        row.extra.toLowerCase(),
      ]),
    ).toEqual(expected);
  }

  const [indexes] = await pool.execute<
    (RowDataPacket & {
      table_name: string;
      index_name: string;
      non_unique: number;
      sequence: number;
      column_name: string;
    })[]
  >(
    `SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name, NON_UNIQUE AS non_unique,
            SEQ_IN_INDEX AS sequence, COLUMN_NAME AS column_name
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME IN ('users', 'auth_tokens', 'user_sessions')
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    [databaseOptions.database],
  );
  expect(
    indexes
      .map((row) => [
        row.table_name,
        row.index_name,
        Number(row.non_unique),
        Number(row.sequence),
        row.column_name,
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  ).toEqual(
    [
      ['auth_tokens', 'auth_tokens_expiry_idx', 1, 1, 'expires_at'],
      ['auth_tokens', 'auth_tokens_hash_uq', 0, 1, 'token_hash'],
      ['auth_tokens', 'auth_tokens_user_type_expiry_idx', 1, 1, 'user_id'],
      ['auth_tokens', 'auth_tokens_user_type_expiry_idx', 1, 2, 'type'],
      ['auth_tokens', 'auth_tokens_user_type_expiry_idx', 1, 3, 'expires_at'],
      ['auth_tokens', 'PRIMARY', 0, 1, 'id'],
      ['user_sessions', 'user_sessions_expiry_idx', 1, 1, 'expires_at'],
      ['user_sessions', 'user_sessions_hash_uq', 0, 1, 'token_hash'],
      ['user_sessions', 'user_sessions_user_revoked_idx', 1, 1, 'user_id'],
      ['user_sessions', 'user_sessions_user_revoked_idx', 1, 2, 'revoked_at'],
      ['user_sessions', 'PRIMARY', 0, 1, 'id'],
      ['users', 'users_email_uq', 0, 1, 'email'],
      ['users', 'PRIMARY', 0, 1, 'id'],
    ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );

  const [foreignKeys] = await pool.execute<
    (RowDataPacket & {
      table_name: string;
      constraint_name: string;
      column_name: string;
      referenced_table: string;
      referenced_column: string;
      delete_rule: string;
    })[]
  >(
    `SELECT k.TABLE_NAME AS table_name, k.CONSTRAINT_NAME AS constraint_name,
            k.COLUMN_NAME AS column_name, k.REFERENCED_TABLE_NAME AS referenced_table,
            k.REFERENCED_COLUMN_NAME AS referenced_column, r.DELETE_RULE AS delete_rule
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
          AND r.TABLE_NAME = k.TABLE_NAME
     WHERE k.CONSTRAINT_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       AND k.TABLE_NAME IN ('users', 'auth_tokens', 'user_sessions')
     ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME`,
    [databaseOptions.database],
  );
  expect(
    foreignKeys.map((row) => [
      row.table_name,
      row.constraint_name,
      row.column_name,
      row.referenced_table,
      row.referenced_column,
      row.delete_rule,
    ]),
  ).toEqual([
    ['auth_tokens', 'auth_tokens_user_fk', 'user_id', 'users', 'id', 'CASCADE'],
    ['user_sessions', 'user_sessions_user_fk', 'user_id', 'users', 'id', 'CASCADE'],
  ]);
}

function requiredValue(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env.test`);
  return value;
}

function testDatabaseName(): string {
  const database = requiredValue('DB_TEST_DATABASE');
  if (database !== 'job_scout_test') {
    throw new Error('DB_TEST_DATABASE must be job_scout_test');
  }
  return database;
}
