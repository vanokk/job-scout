import { createPool } from 'mysql2/promise';
import { afterEach, expect, test, vi } from 'vitest';

import { DatabaseService } from '../../../../apps/api/src/database/database.service';

vi.mock('mysql2/promise', () => ({ createPool: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

test('rejects a remote test database host before creating a pool', () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('DB_TEST_DATABASE', 'job_scout_test');
  vi.stubEnv('DB_TEST_HOST', 'database.example.test');
  vi.stubEnv('DB_TEST_PORT', '3306');
  vi.stubEnv('DB_TEST_USER', 'test');

  expect(() => new DatabaseService()).toThrow('DB_TEST_HOST must point to this machine');
  expect(createPool).not.toHaveBeenCalled();
});
