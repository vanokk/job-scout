import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import type { MySql2Database } from 'drizzle-orm/mysql2';
import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { DatabaseService } from '../../../apps/api/src/database/database.service';
import {
  scanJobs,
  scanTasks,
  searchProfiles,
  sources,
  userVacancies,
  users,
  vacancies,
  vacancySightings,
} from '../../../apps/api/src/database/schema';

const checkConstraintErrno = 4025;
const invalidEnumErrno = 1265;
const observedAt = new Date('2026-12-27T13:14:15.432Z');
const profileCriteria = {
  name: 'Search',
  levels: [],
  requiredTechnologies: [],
  excludedTechnologies: [],
  requiredKeywords: [],
  excludedKeywords: [],
  workFormats: [],
  regions: [],
  enabledSources: ['dou'],
};

let database: DatabaseService;
let connection: PoolConnection | undefined;
let db: MySql2Database;

describe('search schema on MariaDB', () => {
  beforeAll(() => {
    vi.stubEnv('NODE_ENV', 'test');
    database = new DatabaseService();
  });

  beforeEach(async () => {
    connection = await database.pool.getConnection();
    await connection.beginTransaction();
    db = drizzle(connection);
  });

  afterEach(async () => {
    try {
      await connection?.rollback();
    } finally {
      connection?.release();
      connection = undefined;
    }
  });

  afterAll(async () => {
    try {
      await database?.onModuleDestroy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('preserves independent tracking and history for two owners across multiple profiles', async () => {
    const owner = await insertUser();
    const otherOwner = await insertUser();
    const firstProfile = await insertProfile(owner);
    const secondProfile = await insertProfile(owner);
    const otherProfile = await insertProfile(otherOwner);
    expect(
      await db
        .select({ id: searchProfiles.id })
        .from(searchProfiles)
        .where(eq(searchProfiles.userId, owner))
        .orderBy(searchProfiles.id),
    ).toEqual([{ id: firstProfile }, { id: secondProfile }]);

    const sourceId = await insertSource();
    const vacancy = vacancyValues(sourceId);
    const vacancyId = await insertVacancy(vacancy);
    await db.insert(userVacancies).values([
      {
        userId: owner,
        vacancyId,
        searchProfileId: firstProfile,
        status: 'applied',
        note: 'First note',
        appliedAt: observedAt,
      },
      { userId: otherOwner, vacancyId, searchProfileId: otherProfile, note: 'Other note' },
    ]);
    const personalFields = {
      searchProfileId: userVacancies.searchProfileId,
      status: userVacancies.status,
      note: userVacancies.note,
      appliedAt: userVacancies.appliedAt,
    };
    expect(
      await db.select(personalFields).from(userVacancies).where(eq(userVacancies.userId, owner)),
    ).toEqual([
      {
        searchProfileId: firstProfile,
        status: 'applied',
        note: 'First note',
        appliedAt: observedAt,
      },
    ]);
    expect(
      await db
        .select(personalFields)
        .from(userVacancies)
        .where(eq(userVacancies.userId, otherOwner)),
    ).toEqual([
      { searchProfileId: otherProfile, status: 'new', note: 'Other note', appliedAt: null },
    ]);
    await expectConstraint(
      db.insert(userVacancies).values({
        userId: owner,
        vacancyId,
        searchProfileId: secondProfile,
      }),
      'ER_DUP_ENTRY',
    );

    const firstRun = await insertRun(owner, firstProfile, sourceId, vacancyId);
    const secondRun = await insertRun(owner, secondProfile, sourceId, vacancyId);
    const otherRun = await insertRun(otherOwner, otherProfile, sourceId, vacancyId);
    expect(await sightingTasksFor(owner)).toEqual([
      { id: firstRun.taskId },
      { id: secondRun.taskId },
    ]);
    expect(await sightingTasksFor(otherOwner)).toEqual([{ id: otherRun.taskId }]);
    expect(
      await db
        .select({
          id: vacancies.id,
          urlHash: vacancies.urlHash,
          firstSeenAt: vacancies.firstSeenAt,
          stack: vacancies.stack,
        })
        .from(vacancies)
        .where(eq(vacancies.id, vacancyId)),
    ).toEqual([
      { id: vacancyId, urlHash: vacancy.urlHash, firstSeenAt: observedAt, stack: vacancy.stack },
    ]);
  });

  test('rejects foreign profiles even for existing users and allows a missing first profile', async () => {
    const owner = await insertUser();
    const otherOwner = await insertUser();
    const otherProfile = await insertProfile(otherOwner);
    const sourceId = await insertSource();
    const vacancyId = await insertVacancy(vacancyValues(sourceId));

    await expectConstraint(
      db.insert(userVacancies).values({
        userId: owner,
        vacancyId,
        searchProfileId: otherProfile,
      }),
      'ER_NO_REFERENCED_ROW_2',
    );
    await expectConstraint(
      db.insert(scanJobs).values(jobValues(owner, otherProfile)),
      'ER_NO_REFERENCED_ROW_2',
    );
    await db.insert(userVacancies).values({ userId: owner, vacancyId });
    const [tracked] = await db
      .select({ profileId: userVacancies.searchProfileId })
      .from(userVacancies)
      .where(eq(userVacancies.userId, owner));
    expect(tracked).toEqual({ profileId: null });
    await expectConstraint(
      db
        .update(userVacancies)
        .set({ searchProfileId: otherProfile })
        .where(and(eq(userVacancies.userId, owner), eq(userVacancies.vacancyId, vacancyId))),
      'ER_NO_REFERENCED_ROW_2',
    );
  });

  test('enforces catalog, job, task and sighting identity at their respective scopes', async () => {
    const owner = await insertUser();
    const otherOwner = await insertUser();
    const ownerProfile = await insertProfile(owner);
    const otherOwnerProfile = await insertProfile(otherOwner);
    const sourceId = await insertSource();
    const otherSourceId = await insertSource();
    const original = { ...vacancyValues(sourceId), externalId: 'Ref-1' };
    const vacancyId = await insertVacancy(original);
    await expectConstraint(
      db.insert(vacancies).values({
        ...vacancyValues(sourceId),
        externalId: original.externalId,
      }),
      'ER_DUP_ENTRY',
    );
    await expectConstraint(
      db.insert(vacancies).values({
        ...vacancyValues(otherSourceId),
        urlHash: original.urlHash,
      }),
      'ER_DUP_ENTRY',
    );
    await db
      .insert(vacancies)
      .values([
        { ...vacancyValues(sourceId), externalId: 'REF-1' },
        { ...vacancyValues(sourceId), externalId: 'Ref-1 ' },
        { ...vacancyValues(otherSourceId), externalId: 'Ref-1' },
        vacancyValues(sourceId),
        vacancyValues(sourceId),
      ]);

    const firstRun = await insertRun(owner, ownerProfile, sourceId, vacancyId);
    await expectConstraint(
      db.insert(scanJobs).values(jobValues(owner, ownerProfile, firstRun.idempotencyKey)),
      'ER_DUP_ENTRY',
    );
    await db
      .insert(scanJobs)
      .values(jobValues(otherOwner, otherOwnerProfile, firstRun.idempotencyKey));
    await expectConstraint(
      db.insert(scanTasks).values(taskValues(firstRun.jobId, sourceId)),
      'ER_DUP_ENTRY',
    );
    await expectConstraint(
      db.insert(vacancySightings).values(sightingValues(firstRun.taskId, vacancyId)),
      'ER_DUP_ENTRY',
    );
  });

  test('checks stored values and preserves exact numeric and binary types', async () => {
    const [wideId] = await db
      .select({
        id: sql`CAST(9007199254740993 AS UNSIGNED)`.mapWith(searchProfiles.id),
      })
      .from(sources)
      .where(eq(sources.code, 'dou'));
    expect(wideId).toEqual({ id: 9007199254740993n });

    const userId = await insertUser();
    await expectConstraint(
      db.insert(searchProfiles).values({
        ...profileCriteria,
        userId,
        salaryMin: '100.00',
      }),
      checkConstraintErrno,
    );
    await expectConstraint(
      db.insert(searchProfiles).values({
        ...profileCriteria,
        userId,
        salaryMin: '-1.00',
        salaryPeriod: 'month',
        salaryCurrency: 'EUR',
      }),
      checkConstraintErrno,
    );
    await expectConstraint(
      db.insert(searchProfiles).values({
        ...profileCriteria,
        userId,
        maxAgeDays: 0,
      }),
      checkConstraintErrno,
    );
    await expectConstraint(
      db.insert(searchProfiles).values({
        ...profileCriteria,
        userId,
        levels: sql`${'invalid JSON'}`,
      }),
      checkConstraintErrno,
    );

    const profileId = await insertProfile(userId);
    await expectConstraint(
      db.insert(scanJobs).values({
        ...jobValues(userId, profileId),
        status: sql`${'invalid-status'}`,
      }),
      invalidEnumErrno,
    );

    const sourceId = await insertSource();
    await expectConstraint(
      db.update(sources).set({ minIntervalSeconds: 0 }).where(eq(sources.id, sourceId)),
      checkConstraintErrno,
    );
    await expectConstraint(
      db.insert(vacancies).values({
        ...vacancyValues(sourceId),
        externalId: '',
      }),
      checkConstraintErrno,
    );
    await expectConstraint(
      db.insert(vacancies).values({
        ...vacancyValues(sourceId),
        salaryMin: '100.00',
        salaryMax: '99.00',
      }),
      checkConstraintErrno,
    );
  });

  test('restricts parent deletion and cascades only scan descendants', async () => {
    const owner = await insertUser();
    const otherOwner = await insertUser();
    const profileId = await insertProfile(owner);
    const otherProfile = await insertProfile(otherOwner);
    const sourceId = await insertSource();
    const vacancyId = await insertVacancy(vacancyValues(sourceId));
    const run = await insertRun(owner, profileId, sourceId, vacancyId);
    const otherRun = await insertRun(otherOwner, otherProfile, sourceId, vacancyId);
    await db.insert(userVacancies).values({ userId: owner, vacancyId, searchProfileId: profileId });
    await db
      .insert(userVacancies)
      .values({ userId: otherOwner, vacancyId, searchProfileId: otherProfile });

    await expectConstraint(db.delete(users).where(eq(users.id, owner)), 'ER_ROW_IS_REFERENCED_2');
    await expectConstraint(
      db.delete(searchProfiles).where(eq(searchProfiles.id, profileId)),
      'ER_ROW_IS_REFERENCED_2',
    );
    await expectConstraint(
      db.delete(sources).where(eq(sources.id, sourceId)),
      'ER_ROW_IS_REFERENCED_2',
    );
    await expectConstraint(
      db.delete(vacancies).where(eq(vacancies.id, vacancyId)),
      'ER_ROW_IS_REFERENCED_2',
    );

    await db.delete(userVacancies).where(eq(userVacancies.userId, owner));
    await db.delete(scanJobs).where(eq(scanJobs.userId, owner));
    await db.delete(searchProfiles).where(eq(searchProfiles.userId, owner));
    await db.delete(users).where(eq(users.id, owner));
    expect(await db.select().from(scanTasks).where(eq(scanTasks.id, run.taskId))).toEqual([]);
    expect(
      await db.select().from(vacancySightings).where(eq(vacancySightings.scanTaskId, run.taskId)),
    ).toEqual([]);
    expect(await sightingTasksFor(otherOwner)).toEqual([{ id: otherRun.taskId }]);
    expect(
      await db.select({ id: vacancies.id }).from(vacancies).where(eq(vacancies.id, vacancyId)),
    ).toEqual([{ id: vacancyId }]);
  });
});

async function insertAndReadId(insert: PromiseLike<unknown>): Promise<bigint> {
  if (!connection) throw new Error('Test connection was not initialized');

  await insert;
  // Read the connection-local ID as text to preserve values above Number.MAX_SAFE_INTEGER.
  const [[{ id }]] = await connection.query<(RowDataPacket & { id: string })[]>(
    'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id',
  );
  return BigInt(id);
}

function insertUser() {
  const email = `search-${randomBytes(8).toString('hex')}@example.test`;
  return insertAndReadId(db.insert(users).values({ email }));
}

function insertProfile(userId: bigint) {
  return insertAndReadId(db.insert(searchProfiles).values({ ...profileCriteria, userId }));
}

function insertSource() {
  const code = `test-${randomBytes(8).toString('hex')}`;
  return insertAndReadId(
    db.insert(sources).values({
      code,
      name: code,
      baseUrl: 'https://example.test',
      enabled: false,
      minIntervalSeconds: 1,
    }),
  );
}

function insertVacancy(values: ReturnType<typeof vacancyValues>) {
  return insertAndReadId(db.insert(vacancies).values(values));
}

function vacancyValues(sourceId: bigint) {
  const url = `https://example.test/jobs/${randomBytes(8).toString('hex')}`;
  return {
    sourceId,
    originalUrl: url,
    normalizedUrl: url,
    urlHash: randomBytes(32),
    contentHash: randomBytes(32),
    title: 'Search fixture',
    stack: ['TypeScript'],
    firstSeenAt: observedAt,
    lastSeenAt: observedAt,
  };
}

function jobValues(userId: bigint, searchProfileId: bigint, idempotencyKey = randomBytes(16)) {
  return {
    userId,
    searchProfileId,
    idempotencyKey,
    profileSnapshot: { version: 1 },
    status: 'queued',
  } as const;
}

function taskValues(scanJobId: bigint, sourceId: bigint) {
  return { scanJobId, sourceId, status: 'queued', nextAttemptAt: observedAt } as const;
}

function sightingValues(scanTaskId: bigint, vacancyId: bigint) {
  return {
    scanTaskId,
    vacancyId,
    seenAt: observedAt,
    sourceObservedAt: observedAt,
    matchesProfile: true,
    isNewForUser: false,
    isNewGlobal: false,
  };
}

async function insertRun(owner: bigint, profileId: bigint, sourceId: bigint, vacancyId: bigint) {
  const values = jobValues(owner, profileId);
  const jobId = await insertAndReadId(db.insert(scanJobs).values(values));
  const taskId = await insertAndReadId(db.insert(scanTasks).values(taskValues(jobId, sourceId)));
  await db.insert(vacancySightings).values(sightingValues(taskId, vacancyId));
  return { jobId, taskId, idempotencyKey: values.idempotencyKey };
}

function sightingTasksFor(userId: bigint) {
  return db
    .select({ id: scanTasks.id })
    .from(vacancySightings)
    .innerJoin(scanTasks, eq(scanTasks.id, vacancySightings.scanTaskId))
    .innerJoin(scanJobs, eq(scanJobs.id, scanTasks.scanJobId))
    .where(eq(scanJobs.userId, userId))
    .orderBy(scanTasks.id);
}

async function expectConstraint(query: PromiseLike<unknown>, error: number | string) {
  const cause = typeof error === 'number' ? { errno: error } : { code: error };
  await expect(query).rejects.toMatchObject({ cause });
}
