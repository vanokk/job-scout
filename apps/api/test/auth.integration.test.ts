import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { createPool } from 'mysql2/promise';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LocalEmailAdapter } from '../src/auth/local-email.adapter';
import { AppModule } from '../src/app.module';

const databaseOptions = {
  host: requiredValue('DB_TEST_HOST'),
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

describe('email/password authentication API', () => {
  beforeAll(async () => {
    const migrationPool = createPool(databaseOptions);
    try {
      const [existingAuthTables] = await listAuthTables(migrationPool);
      const [migrationJournal] = await migrationPool.query<
        (RowDataPacket & { table_name: string })[]
      >(
        `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = '__drizzle_migrations'`,
        [databaseOptions.database],
      );
      let migrationAlreadyApplied = false;
      if (migrationJournal.length > 0) {
        const [migrationRows] = await migrationPool.execute<(RowDataPacket & { id: number })[]>(
          'SELECT id FROM `__drizzle_migrations` WHERE `created_at` = ? LIMIT 1',
          [1798156800000],
        );
        migrationAlreadyApplied = migrationRows.length > 0;
      }
      let existingAuthData = false;
      for (const tableName of existingAuthTables) {
        const [rows] = await migrationPool.query<
          (RowDataPacket & { row_count: number | string })[]
        >(`SELECT COUNT(*) AS row_count FROM \`${tableName}\``);
        existingAuthData ||= Number(rows[0]?.row_count) > 0;
      }
      if (!migrationAlreadyApplied) {
        if (existingAuthData) {
          throw new Error(
            'Auth tables contain data without the matching Drizzle migration record; refusing to alter them',
          );
        }

        if (existingAuthTables.length === 0) {
          await migrationPool.query(`
            CREATE TABLE \`users\` (
              \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
              \`email\` VARCHAR(254) NOT NULL,
              \`password_hash\` VARCHAR(255) NULL,
              \`email_verified_at\` DATETIME(3) NULL,
              \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
              \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
              PRIMARY KEY (\`id\`),
              UNIQUE KEY \`users_email_uq\` (\`email\`)
            )
          `);
        }
      }

      await migrate(drizzle(migrationPool), { migrationsFolder: 'apps/api/drizzle' });
      const [tableRows] = await listAuthTables(migrationPool);
      expect(tableRows.map((row) => row.table_name).sort()).toEqual([
        'auth_tokens',
        'user_sessions',
        'users',
      ]);
      await expectAuthSchema(migrationPool);

      if (!existingAuthData) {
        await migrationPool.query('DROP TABLE `user_sessions`');
        await migrationPool.query('DROP TABLE `auth_tokens`');
        await migrationPool.query('DROP TABLE `users`');
        const [rollbackResult] = await migrationPool.execute<ResultSetHeader>(
          'DELETE FROM `__drizzle_migrations` WHERE `created_at` = ?',
          [1798156800000],
        );
        expect(rollbackResult.affectedRows).toBe(1);
        const [rolledBackTables] = await listAuthTables(migrationPool);
        expect(rolledBackTables).toHaveLength(0);

        await migrationPool.query(`
          CREATE TABLE IF NOT EXISTS \`users\` (
            \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            \`email\` VARCHAR(254) NOT NULL,
            \`password_hash\` VARCHAR(255) NULL,
            \`email_verified_at\` DATETIME(3) NULL,
            \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
            \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`users_email_uq\` (\`email\`)
          )
        `);
        await migrate(drizzle(migrationPool), { migrationsFolder: 'apps/api/drizzle' });
        const [restoredTables] = await listAuthTables(migrationPool);
        expect(restoredTables.map((row) => row.table_name).sort()).toEqual([
          'auth_tokens',
          'user_sessions',
          'users',
        ]);
        await expectAuthSchema(migrationPool);
      }
    } finally {
      await migrationPool.end();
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
      '/auth/login',
      '/auth/logout',
      '/auth/password-reset/confirm',
      '/auth/password-reset/request',
      '/auth/register',
      '/auth/session',
      '/auth/verify-email',
      '/health',
    ]);
    expect(openApi.components?.securitySchemes).toHaveProperty('session');
  });

  afterAll(async () => {
    for (const email of createdEmails) await cleanupUser(email);
    await app?.close();
  });

  test('registers, verifies once, logs in, logs out, resets with one-use tokens and revokes sessions', async () => {
    const email = `auth-${randomBytes(8).toString('hex')}@example.test`;
    createdEmails.push(email);
    const initialPassword = 'initial-password-123';
    const newPassword = 'updated-password-456';

    const registerResponse = await request('POST', '/auth/register', {
      email: ` ${email.toUpperCase()} `,
      password: initialPassword,
    });
    expect(registerResponse.status).toBe(202);
    expect(
      (
        await request('POST', '/auth/login', {
          email,
          password: initialPassword,
        })
      ).status,
    ).toBe(401);
    const verification = emailAdapter.takeLatest(email, 'Подтверждение email JobScout');
    expect(verification?.token).toBeTruthy();

    const verifyResponse = await request('POST', '/auth/verify-email', {
      token: verification?.token,
    });
    expect(verifyResponse.status).toBe(200);
    expect(
      (await request('POST', '/auth/verify-email', { token: verification?.token })).status,
    ).toBe(400);

    expect(
      (await request('POST', '/auth/login', { email, password: 'wrong-password-123' })).status,
    ).toBe(401);
    const loginResponse = await request('POST', '/auth/login', {
      email,
      password: initialPassword,
    });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(loginResponse.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
    const firstCookie = cookieValue(loginResponse);
    expect(firstCookie).toBeTruthy();
    expect((await request('GET', '/auth/session', undefined, firstCookie)).status).toBe(200);

    expect((await request('POST', '/auth/logout', undefined, firstCookie)).status).toBe(204);
    expect((await request('GET', '/auth/session', undefined, firstCookie)).status).toBe(401);

    const secondLogin = await request('POST', '/auth/login', { email, password: initialPassword });
    const secondCookie = cookieValue(secondLogin);
    expect(secondCookie).toBeTruthy();
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    expect((await request('POST', '/auth/password-reset/request', { email })).status).toBe(202);
    const resetTokenA = emailAdapter.takeLatest(email, 'Сброс пароля JobScout')?.token;
    const resetTokenB = emailAdapter.takeLatest(email, 'Сброс пароля JobScout')?.token;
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
});

async function request(
  method: string,
  path: string,
  body?: unknown,
  sessionToken?: string,
): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(sessionToken ? { cookie: `job_scout_session=${sessionToken}` } : {}),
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
  const pool = createPool(databaseOptions);
  await pool.execute('DELETE FROM users WHERE email = ?', [email]);
  await pool.end();
}

function listAuthTables(pool: ReturnType<typeof createPool>) {
  return pool.query<(RowDataPacket & { table_name: string })[]>(
    `SELECT TABLE_NAME AS table_name FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('users', 'auth_tokens', 'user_sessions')`,
    [databaseOptions.database],
  );
}

async function expectAuthSchema(pool: ReturnType<typeof createPool>): Promise<void> {
  const expectedColumns: Record<string, string[]> = {
    users: ['id', 'email', 'password_hash', 'email_verified_at', 'created_at', 'updated_at'],
    auth_tokens: ['id', 'user_id', 'type', 'token_hash', 'expires_at', 'consumed_at', 'created_at'],
    user_sessions: [
      'id',
      'user_id',
      'token_hash',
      'expires_at',
      'revoked_at',
      'last_seen_at',
      'created_at',
    ],
  };

  for (const [tableName, expected] of Object.entries(expectedColumns)) {
    const [rows] = await pool.execute<(RowDataPacket & { column_name: string })[]>(
      `SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [databaseOptions.database, tableName],
    );
    expect(rows.map((row) => row.column_name)).toEqual(expected);
  }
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
