import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { createConnection } from 'mysql2/promise';

const migrationConfig = { migrationsFolder: 'apps/api/drizzle' };
const [authMigration, registration, compatibility, searchMigration] =
  readMigrationFiles(migrationConfig);
const authMigrations = [authMigration, registration, compatibility];
const authTables = ['__drizzle_migrations', 'auth_tokens', 'user_sessions', 'users'];
const searchTablesInDropOrder = [
  'vacancy_sightings',
  'scan_tasks',
  'scan_jobs',
  'user_vacancies',
  'vacancies',
  'search_profiles',
  'sources',
];
const seeds = [
  {
    code: 'djinni',
    name: 'Djinni',
    baseUrl: 'https://djinni.co',
    enabled: 0,
    minIntervalSeconds: 1,
    lastFetchedAt: null,
    nextAllowedAt: null,
    fetchLockedUntil: null,
    fetchLeaseToken: null,
    isUntouched: 'yes',
  },
  {
    code: 'dou',
    name: 'DOU',
    baseUrl: 'https://jobs.dou.ua',
    enabled: 0,
    minIntervalSeconds: 1,
    lastFetchedAt: null,
    nextAllowedAt: null,
    fetchLockedUntil: null,
    fetchLeaseToken: null,
    isUntouched: 'yes',
  },
];

test('guards partial migrations and rolls back/reapplies only the search migration', async () => {
  const connection = await createConnection(databaseOptions());
  try {
    const [[{ locked }]] = await connection.query(
      "SELECT GET_LOCK('job-scout-rollback-test', 0) AS locked",
    );
    assert.equal(Number(locked), 1, 'Another rollback test is using this server');
    assert.deepEqual(await listTables(connection), [], 'Use a fresh and completely empty database');

    await verifyPartialMigrationStops(connection, authMigration, 'users', [], []);
    await migrate(drizzle(connection), migrationConfig);
    await verifySearchSchema(connection);
    const authFixture = await createAuthFixture(connection);

    await verifyRollbackRejectsSearchData(connection, authFixture.id);
    await rollbackSearch(connection);
    assert.deepEqual(await listTables(connection), authTables);
    await expectJournal(connection, authMigrations);
    await verifyAuthFixture(connection, authFixture);

    await verifyPartialMigrationStops(
      connection,
      searchMigration,
      'search_profiles',
      authTables,
      authMigrations,
    );
    await migrate(drizzle(connection), migrationConfig);
    await migrate(drizzle(connection), migrationConfig);
    await verifySearchSchema(connection);
    await verifyAuthFixture(connection, authFixture);
    await connection.execute('DELETE FROM users WHERE id = ?', [authFixture.id]);
  } finally {
    await connection.end();
  }
});

function databaseOptions() {
  const { DB_TEST_HOST: host, DB_TEST_DATABASE: database, DB_TEST_USER: user } = process.env;
  const port = Number(process.env.DB_TEST_PORT);
  assert.ok(['127.0.0.1', '::1', 'localhost'].includes(host), 'Use a DB_TEST_HOST on this machine');
  assert.equal(database, 'job_scout_rollback_test', 'Use the dedicated rollback test database');
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Set a valid DB_TEST_PORT');
  assert.ok(user, 'Set DB_TEST_USER');
  return {
    host,
    port,
    user,
    database,
    password: process.env.DB_TEST_PASSWORD ?? '',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
  };
}

async function listTables(connection) {
  const [rows] = await connection.query(
    'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()',
  );
  return rows.map(({ name }) => name).sort();
}

async function expectJournal(connection, expectedMigrations) {
  const [rows] = await connection.query(
    'SELECT hash, created_at AS createdAt FROM __drizzle_migrations ORDER BY created_at',
  );
  assert.deepEqual(
    rows,
    expectedMigrations.map(({ hash, folderMillis }) => ({
      hash,
      createdAt: String(folderMillis),
    })),
  );
}

async function verifyPartialMigrationStops(
  connection,
  migration,
  partialTable,
  previousTables,
  previousMigrations,
) {
  await connection.query(migration.sql[0]);
  await assert.rejects(
    migrate(drizzle(connection), migrationConfig),
    (error) => (error.cause ?? error).code === 'ER_TABLE_EXISTS_ERROR',
  );
  const expectedTables = new Set([...previousTables, '__drizzle_migrations', partialTable]);
  assert.deepEqual(await listTables(connection), [...expectedTables].sort());
  await expectJournal(connection, previousMigrations);
  const [[{ total }]] = await connection.query('SELECT COUNT(*) AS total FROM ??', [partialTable]);
  assert.equal(Number(total), 0);
  await connection.query('DROP TABLE ??', [partialTable]);
}

async function verifySearchSchema(connection) {
  assert.deepEqual(
    await listTables(connection),
    [...authTables, ...searchTablesInDropOrder].sort(),
  );
  await expectJournal(connection, [...authMigrations, searchMigration]);
  await expectSearchSeeds(connection);
}

async function expectSearchSeeds(connection) {
  const [rows] = await connection.query(`
    SELECT code, name, base_url AS baseUrl, enabled, min_interval_seconds AS minIntervalSeconds,
      last_fetched_at AS lastFetchedAt, next_allowed_at AS nextAllowedAt,
      fetch_locked_until AS fetchLockedUntil, fetch_lease_token AS fetchLeaseToken,
      IF(updated_at = created_at, 'yes', 'no') AS isUntouched
    FROM sources ORDER BY code
  `);
  assert.deepEqual(rows, seeds, 'The sources table contains data beyond the migration seeds');
}

async function createAuthFixture(connection) {
  const user = {
    id: '9007199254740993',
    email: 'search-rollback@example.test',
    fullName: 'Rollback fixture',
  };
  const tokenHash = Buffer.alloc(32, 1);
  const sessionHash = Buffer.alloc(32, 2);
  await connection.execute('INSERT INTO users (id, email, full_name) VALUES (?, ?, ?)', [
    user.id,
    user.email,
    user.fullName,
  ]);
  await connection.execute(
    `
    INSERT INTO auth_tokens (user_id, type, token_hash, expires_at)
    VALUES (?, 'password_reset', ?, '2026-12-27 21:00:00')
  `,
    [user.id, tokenHash],
  );
  await connection.execute(
    `
    INSERT INTO user_sessions (user_id, token_hash, expires_at)
    VALUES (?, ?, '2026-12-27 21:00:00')
  `,
    [user.id, sessionHash],
  );
  return { ...user, tokenHash, sessionHash };
}

async function verifyAuthFixture(connection, fixture) {
  const [rows] = await connection.query(
    `
    SELECT u.id, u.email, u.full_name AS fullName, t.token_hash AS tokenHash, s.token_hash AS sessionHash
    FROM users u
    JOIN auth_tokens t ON t.user_id = u.id
    JOIN user_sessions s ON s.user_id = u.id
    WHERE u.id = ?
  `,
    [fixture.id],
  );
  assert.deepEqual(rows, [fixture]);
}

async function verifyRollbackRejectsSearchData(connection, userId) {
  await connection.execute(
    `
    INSERT INTO search_profiles (user_id, name, levels, required_technologies, excluded_technologies,
      required_keywords, excluded_keywords, work_formats, regions, enabled_sources)
    VALUES (?, 'Rollback guard fixture', '[]', '[]', '[]', '[]', '[]', '[]', '[]', '[]')
  `,
    [userId],
  );
  await assert.rejects(rollbackSearch(connection), /search_profiles contains data/);
  const [result] = await connection.execute('DELETE FROM search_profiles WHERE user_id = ?', [
    userId,
  ]);
  assert.equal(result.affectedRows, 1);
}

async function rollbackSearch(connection) {
  await verifySearchSchema(connection);
  for (const table of searchTablesInDropOrder) {
    if (table === 'sources') continue; // verifySearchSchema checks the complete seed state.
    const [[{ total }]] = await connection.query('SELECT COUNT(*) AS total FROM ??', [table]);
    assert.equal(Number(total), 0, `${table} contains data; stopping rollback`);
  }

  for (const table of searchTablesInDropOrder) await connection.query('DROP TABLE ??', [table]);
  const [result] = await connection.execute(
    'DELETE FROM __drizzle_migrations WHERE created_at = ? AND hash = ?',
    [searchMigration.folderMillis, searchMigration.hash],
  );
  assert.equal(result.affectedRows, 1);
}
