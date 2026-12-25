import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { RowDataPacket } from 'mysql2';
import { createConnection } from 'mysql2/promise';

const requiredValue = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env.test`);
  return value;
};

const port = Number(requiredValue('DB_TEST_PORT'));
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('DB_TEST_PORT must be a valid TCP port');
}
const host = requiredValue('DB_TEST_HOST');
if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
  throw new Error('DB_TEST_HOST must point to this machine');
}
const database = requiredValue('DB_TEST_DATABASE');
if (database !== 'job_scout_test') {
  throw new Error('DB_TEST_DATABASE must be job_scout_test');
}

let connection: Awaited<ReturnType<typeof createConnection>> | undefined;

describe('MariaDB integration', () => {
  beforeAll(async () => {
    connection = await createConnection({
      host,
      port,
      user: requiredValue('DB_TEST_USER'),
      password: process.env.DB_TEST_PASSWORD ?? '',
      database,
      charset: 'utf8mb4',
      timezone: 'Z',
    });
  });

  afterAll(async () => {
    await connection?.end();
  });

  test('connects to MariaDB 11.4 and runs a read-only query', async () => {
    if (!connection) throw new Error('Database connection was not initialized');

    const [rows] = await connection.query<(RowDataPacket & { version: string; ok: number })[]>(
      'SELECT VERSION() AS version, 1 AS ok',
    );

    expect(rows[0]?.version).toMatch(/^11\.4\./);
    expect(rows[0]?.ok).toBe(1);
  });
});
