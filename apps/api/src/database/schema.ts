import {
  bigint,
  binary,
  boolean,
  char,
  check,
  customType,
  datetime,
  decimal,
  foreignKey,
  index,
  int,
  json,
  mediumtext,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

export const users = mysqlTable(
  'users',
  {
    id: bigint('id', { mode: 'bigint', unsigned: true }).autoincrement().primaryKey(),
    email: varchar('email', { length: 254 }).notNull(),
    passwordHash: varchar('password_hash', { length: 255 }),
    emailVerifiedAt: datetime('email_verified_at', { mode: 'date', fsp: 3 }),
    createdAt: datetime('created_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
    fullName: varchar('full_name', { length: 120 }),
  },
  (table) => [uniqueIndex('users_email_uq').on(table.email)],
);

export const authTokens = mysqlTable(
  'auth_tokens',
  {
    id: bigint('id', { mode: 'bigint', unsigned: true }).autoincrement().primaryKey(),
    userId: bigint('user_id', { mode: 'bigint', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: mysqlEnum('type', ['email_verification', 'password_reset']).notNull(),
    tokenHash: binary('token_hash', { length: 32 }).notNull(),
    expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }).notNull(),
    consumedAt: datetime('consumed_at', { mode: 'date', fsp: 3 }),
    createdAt: datetime('created_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('auth_tokens_hash_uq').on(table.tokenHash),
    index('auth_tokens_user_type_expiry_idx').on(table.userId, table.type, table.expiresAt),
    index('auth_tokens_expiry_idx').on(table.expiresAt),
  ],
);

export const userSessions = mysqlTable(
  'user_sessions',
  {
    id: bigint('id', { mode: 'bigint', unsigned: true }).autoincrement().primaryKey(),
    userId: bigint('user_id', { mode: 'bigint', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: binary('token_hash', { length: 32 }).notNull(),
    expiresAt: datetime('expires_at', { mode: 'date', fsp: 3 }).notNull(),
    revokedAt: datetime('revoked_at', { mode: 'date', fsp: 3 }),
    lastSeenAt: datetime('last_seen_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    createdAt: datetime('created_at', { mode: 'date', fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('user_sessions_hash_uq').on(table.tokenHash),
    index('user_sessions_user_revoked_idx').on(table.userId, table.revokedAt),
    index('user_sessions_expiry_idx').on(table.expiresAt),
  ],
);

const exactVarchar = customType<{
  data: string;
  config: { length: number };
  configRequired: true;
}>({
  // Preserve case and trailing spaces in identifiers regardless of the database default.
  dataType: ({ length }) => `varchar(${length}) character set utf8mb4 collate utf8mb4_nopad_bin`,
});

const binaryBytes = customType<{
  data: Buffer;
  driverData: Buffer;
  config: { length: number };
  configRequired: true;
}>({
  // Drizzle's built-in BINARY column decodes returned bytes as text.
  dataType: ({ length }) => `binary(${length})`,
});

const searchId = (name: string) => bigint(name, { mode: 'bigint', unsigned: true });
const searchTime = (name: string) => datetime(name, { mode: 'date', fsp: 3 });
const salaryAmount = (name: string) => decimal(name, { precision: 12, scale: 2 });
const salaryPeriod = () => mysqlEnum('salary_period', ['month', 'year', 'hour']);

function searchTimestamps() {
  return {
    createdAt: searchTime('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: searchTime('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`),
  };
}

export const searchProfiles = mysqlTable(
  'search_profiles',
  {
    id: searchId('id').autoincrement().primaryKey(),
    userId: searchId('user_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    role: varchar('role', { length: 150 }),
    levels: json('levels').notNull(),
    requiredTechnologies: json('required_technologies').notNull(),
    excludedTechnologies: json('excluded_technologies').notNull(),
    requiredKeywords: json('required_keywords').notNull(),
    excludedKeywords: json('excluded_keywords').notNull(),
    workFormats: json('work_formats').notNull(),
    regions: json('regions').notNull(),
    salaryMin: salaryAmount('salary_min'),
    salaryCurrency: char('salary_currency', { length: 3 }),
    salaryPeriod: salaryPeriod(),
    maxAgeDays: smallint('max_age_days', { unsigned: true }),
    enabledSources: json('enabled_sources').notNull(),
    archivedAt: searchTime('archived_at'),
    ...searchTimestamps(),
  },
  (table) => [
    foreignKey({
      name: 'search_profiles_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }).onDelete('restrict'),
    uniqueIndex('search_profiles_user_id_uq').on(table.userId, table.id),
    index('search_profiles_user_archived_idx').on(table.userId, table.archivedAt),
    check(
      'search_profiles_salary_ck',
      sql`${table.salaryMin} IS NULL OR (${table.salaryMin} >= 0 AND ${table.salaryCurrency} IS NOT NULL AND ${table.salaryPeriod} IS NOT NULL)`,
    ),
    check('search_profiles_max_age_ck', sql`${table.maxAgeDays} > 0`),
  ],
);

export const sources = mysqlTable(
  'sources',
  {
    id: searchId('id').autoincrement().primaryKey(),
    code: exactVarchar('code', { length: 32 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    baseUrl: varchar('base_url', { length: 2048 }).notNull(),
    enabled: boolean('enabled').notNull().default(true),
    minIntervalSeconds: int('min_interval_seconds', { unsigned: true }).notNull(),
    lastFetchedAt: searchTime('last_fetched_at'),
    nextAllowedAt: searchTime('next_allowed_at'),
    fetchLockedUntil: searchTime('fetch_locked_until'),
    fetchLeaseToken: binaryBytes('fetch_lease_token', { length: 16 }),
    ...searchTimestamps(),
  },
  (table) => [
    uniqueIndex('sources_code_uq').on(table.code),
    check('sources_min_interval_ck', sql`${table.minIntervalSeconds} > 0`),
  ],
);

export const vacancies = mysqlTable(
  'vacancies',
  {
    id: searchId('id').autoincrement().primaryKey(),
    sourceId: searchId('source_id').notNull(),
    externalId: exactVarchar('external_id', { length: 191 }),
    originalUrl: varchar('original_url', { length: 2048 }).notNull(),
    normalizedUrl: varchar('normalized_url', { length: 2048 }).notNull(),
    urlHash: binaryBytes('url_hash', { length: 32 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    companyName: varchar('company_name', { length: 255 }),
    companyNormalized: varchar('company_normalized', { length: 255 }),
    summary: text('summary'),
    description: mediumtext('description'),
    descriptionFetchedAt: searchTime('description_fetched_at'),
    stack: json('stack').notNull(),
    workFormat: mysqlEnum('work_format', ['remote', 'office', 'hybrid', 'unknown'])
      .notNull()
      .default('unknown'),
    location: varchar('location', { length: 255 }),
    salaryMin: salaryAmount('salary_min'),
    salaryMax: salaryAmount('salary_max'),
    salaryCurrency: char('salary_currency', { length: 3 }),
    salaryPeriod: salaryPeriod(),
    publishedAt: searchTime('published_at'),
    contentHash: binaryBytes('content_hash', { length: 32 }).notNull(),
    rawPayload: json('raw_payload'),
    firstSeenAt: searchTime('first_seen_at').notNull(),
    lastSeenAt: searchTime('last_seen_at').notNull(),
    ...searchTimestamps(),
  },
  (table) => [
    foreignKey({
      name: 'vacancies_source_fk',
      columns: [table.sourceId],
      foreignColumns: [sources.id],
    }).onDelete('restrict'),
    uniqueIndex('vacancies_source_external_uq').on(table.sourceId, table.externalId),
    uniqueIndex('vacancies_url_hash_uq').on(table.urlHash),
    index('vacancies_source_published_idx').on(table.sourceId, table.publishedAt),
    index('vacancies_last_seen_idx').on(table.lastSeenAt),
    index('vacancies_company_normalized_idx').on(table.companyNormalized),
    check('vacancies_external_id_ck', sql`CHAR_LENGTH(${table.externalId}) > 0`),
    check(
      'vacancies_salary_ck',
      sql`(${table.salaryMin} IS NULL OR ${table.salaryMin} >= 0)
          AND (${table.salaryMax} IS NULL OR ${table.salaryMax} >= 0)
          AND (${table.salaryMin} IS NULL OR ${table.salaryMax} IS NULL OR ${table.salaryMax} >= ${table.salaryMin})`,
    ),
  ],
);

export const userVacancies = mysqlTable(
  'user_vacancies',
  {
    id: searchId('id').autoincrement().primaryKey(),
    userId: searchId('user_id').notNull(),
    vacancyId: searchId('vacancy_id').notNull(),
    searchProfileId: searchId('search_profile_id'),
    status: mysqlEnum('status', ['new', 'interesting', 'applied', 'rejected', 'archived'])
      .notNull()
      .default('new'),
    note: text('note'),
    appliedAt: searchTime('applied_at'),
    lastMatchedAt: searchTime('last_matched_at'),
    ...searchTimestamps(),
  },
  (table) => [
    foreignKey({
      name: 'user_vacancies_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'user_vacancies_vacancy_fk',
      columns: [table.vacancyId],
      foreignColumns: [vacancies.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'user_vacancies_profile_fk',
      columns: [table.userId, table.searchProfileId],
      foreignColumns: [searchProfiles.userId, searchProfiles.id],
    }).onDelete('restrict'),
    uniqueIndex('user_vacancies_user_vacancy_uq').on(table.userId, table.vacancyId),
    index('user_vacancies_user_status_created_idx').on(
      table.userId,
      table.status,
      table.createdAt,
      table.id,
    ),
    index('user_vacancies_user_created_idx').on(table.userId, table.createdAt, table.id),
    index('user_vacancies_user_profile_idx').on(table.userId, table.searchProfileId),
    index('user_vacancies_vacancy_idx').on(table.vacancyId),
  ],
);

export const scanJobs = mysqlTable(
  'scan_jobs',
  {
    id: searchId('id').autoincrement().primaryKey(),
    userId: searchId('user_id').notNull(),
    searchProfileId: searchId('search_profile_id').notNull(),
    idempotencyKey: binaryBytes('idempotency_key', { length: 16 }).notNull(),
    profileSnapshot: json('profile_snapshot').notNull(),
    status: mysqlEnum('status', [
      'queued',
      'running',
      'completed',
      'partial_failed',
      'failed',
    ]).notNull(),
    startedAt: searchTime('started_at'),
    finishedAt: searchTime('finished_at'),
    ...searchTimestamps(),
  },
  (table) => [
    foreignKey({
      name: 'scan_jobs_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'scan_jobs_profile_fk',
      columns: [table.userId, table.searchProfileId],
      foreignColumns: [searchProfiles.userId, searchProfiles.id],
    }).onDelete('restrict'),
    uniqueIndex('scan_jobs_user_idempotency_uq').on(table.userId, table.idempotencyKey),
    index('scan_jobs_user_created_idx').on(table.userId, table.createdAt, table.id),
    index('scan_jobs_status_created_idx').on(table.status, table.createdAt),
    index('scan_jobs_user_profile_idx').on(table.userId, table.searchProfileId),
  ],
);

export const scanTasks = mysqlTable(
  'scan_tasks',
  {
    id: searchId('id').autoincrement().primaryKey(),
    scanJobId: searchId('scan_job_id').notNull(),
    sourceId: searchId('source_id').notNull(),
    status: mysqlEnum('status', ['queued', 'running', 'completed', 'failed']).notNull(),
    attempts: smallint('attempts', { unsigned: true }).notNull().default(0),
    nextAttemptAt: searchTime('next_attempt_at').notNull(),
    lockedAt: searchTime('locked_at'),
    lockedUntil: searchTime('locked_until'),
    workerId: exactVarchar('worker_id', { length: 100 }),
    leaseToken: binaryBytes('lease_token', { length: 16 }),
    startedAt: searchTime('started_at'),
    finishedAt: searchTime('finished_at'),
    errorCode: exactVarchar('error_code', { length: 80 }),
    errorMessage: varchar('error_message', { length: 500 }),
    foundCount: int('found_count', { unsigned: true }).notNull().default(0),
    matchedCount: int('matched_count', { unsigned: true }).notNull().default(0),
    newCount: int('new_count', { unsigned: true }).notNull().default(0),
    ...searchTimestamps(),
  },
  (table) => [
    foreignKey({
      name: 'scan_tasks_job_fk',
      columns: [table.scanJobId],
      foreignColumns: [scanJobs.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'scan_tasks_source_fk',
      columns: [table.sourceId],
      foreignColumns: [sources.id],
    }).onDelete('restrict'),
    uniqueIndex('scan_tasks_job_source_uq').on(table.scanJobId, table.sourceId),
    index('scan_tasks_status_next_attempt_idx').on(table.status, table.nextAttemptAt, table.id),
    index('scan_tasks_status_locked_until_idx').on(table.status, table.lockedUntil),
    index('scan_tasks_source_status_idx').on(table.sourceId, table.status),
  ],
);

export const vacancySightings = mysqlTable(
  'vacancy_sightings',
  {
    scanTaskId: searchId('scan_task_id').notNull(),
    vacancyId: searchId('vacancy_id').notNull(),
    seenAt: searchTime('seen_at').notNull(),
    sourceObservedAt: searchTime('source_observed_at').notNull(),
    matchesProfile: boolean('matches_profile').notNull(),
    isNewForUser: boolean('is_new_for_user').notNull(),
    isNewGlobal: boolean('is_new_global').notNull(),
  },
  (table) => [
    primaryKey({ name: 'vacancy_sightings_pk', columns: [table.scanTaskId, table.vacancyId] }),
    foreignKey({
      name: 'vacancy_sightings_task_fk',
      columns: [table.scanTaskId],
      foreignColumns: [scanTasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'vacancy_sightings_vacancy_fk',
      columns: [table.vacancyId],
      foreignColumns: [vacancies.id],
    }).onDelete('restrict'),
    index('vacancy_sightings_vacancy_observed_idx').on(table.vacancyId, table.sourceObservedAt),
    index('vacancy_sightings_task_matched_new_idx').on(
      table.scanTaskId,
      table.matchesProfile,
      table.isNewForUser,
    ),
  ],
);
