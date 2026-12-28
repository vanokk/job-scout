import { test as base } from '@playwright/test';
import { createPool } from 'mysql2/promise';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { randomUUID } from 'node:crypto';

export const test = base.extend<{
  authEmails: [string, string];
  scanFixture: { pool: Pool; source: string };
}>({
  authEmails: async ({ browserName }, use) => {
    const email = `e2e-${browserName}-${randomUUID()}@example.test`;
    const emails: [string, string] = [
      email,
      `switched-${browserName}-${randomUUID()}@example.test`,
    ];
    const pool = createTestPool();
    try {
      await use(emails);
    } finally {
      try {
        await deleteFixtureScanJobs(pool, emails);
        await pool.execute(
          'DELETE search_profiles FROM search_profiles JOIN users ON users.id = search_profiles.user_id WHERE users.email IN (?, ?)',
          emails,
        );
        await pool.execute('DELETE FROM users WHERE email IN (?, ?)', emails);
      } finally {
        await pool.end();
      }
    }
  },
  scanFixture: async ({ authEmails }, use) => {
    const pool = createTestPool();
    const source = `e2e-${randomUUID().slice(0, 20)}`;
    try {
      const [rows] = await pool.query<(RowDataPacket & { enabled: number })[]>(
        `SELECT EXISTS(SELECT 1 FROM sources
         WHERE code IN ('dou', 'djinni') AND enabled = TRUE) AS enabled`,
      );
      if (!rows[0] || rows[0].enabled) {
        throw new Error('Playwright scan tests require DOU and Djinni to be disabled');
      }
      await use({ pool, source });
    } finally {
      try {
        await deleteFixtureScanJobs(pool, authEmails);
        await pool.execute('DELETE FROM sources WHERE code = ?', [source]);
      } finally {
        await pool.end();
      }
    }
  },
});

function deleteFixtureScanJobs(pool: Pool, emails: [string, string]) {
  return pool.execute(
    'DELETE j FROM scan_jobs j JOIN users u ON u.id = j.user_id WHERE u.email IN (?, ?)',
    emails,
  );
}

function createTestPool() {
  const { DB_TEST_HOST, DB_TEST_PORT, DB_TEST_USER, DB_TEST_PASSWORD, DB_TEST_DATABASE } =
    process.env;
  const port = Number(DB_TEST_PORT);
  if (
    DB_TEST_DATABASE !== 'job_scout_test' ||
    !DB_TEST_HOST ||
    !DB_TEST_USER ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('Playwright account tests require a configured job_scout_test database');
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(DB_TEST_HOST)) {
    throw new Error('DB_TEST_HOST must point to this machine');
  }
  return createPool({
    host: DB_TEST_HOST,
    port,
    user: DB_TEST_USER,
    password: DB_TEST_PASSWORD ?? '',
    database: DB_TEST_DATABASE,
    connectionLimit: 1,
  });
}
