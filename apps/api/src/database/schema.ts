import {
  bigint,
  binary,
  datetime,
  index,
  mysqlEnum,
  mysqlTable,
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
    registrationCompletedAt: datetime('registration_completed_at', { mode: 'date', fsp: 3 }),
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
