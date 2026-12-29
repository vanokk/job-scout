import { Injectable } from '@nestjs/common';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { DatabaseService } from '../database/database.service';
import { hasDatabaseErrorCode, retryLockConflict } from '../database/retry-transaction';
import { AuthError } from './auth.errors';
import { createOpaqueToken, hashOpaqueToken, hashPassword, verifyPassword } from './auth-crypto';
import { LocalEmailAdapter, PASSWORD_RESET_SUBJECT } from './local-email.adapter';

const RESET_LIFETIME_MS = 60 * 60 * 1000;
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const REGISTRATION_ATTEMPTS = 3;

type UserRow = RowDataPacket & {
  id: string;
  email: string;
  password_hash: string | null;
  email_verified_at: Date | null;
};

type AuthTokenRow = RowDataPacket & { id: string; user_id: string; consumed_at: Date | null };
type SessionRow = RowDataPacket & { user_id: string };

export type AuthUser = { id: string; email: string };
export type SessionResult = { user: AuthUser; sessionToken: string };

@Injectable()
export class AuthService {
  private readonly dummyPasswordHash = hashPassword(randomBytes(24).toString('hex'));

  constructor(
    private readonly database: DatabaseService,
    private readonly email: LocalEmailAdapter,
  ) {}

  async register(fullName: string, emailInput: string, password: string): Promise<SessionResult> {
    const email = normalizeEmail(emailInput);
    const passwordHash = await hashPassword(password);
    return this.registerWithRetry(fullName, email, passwordHash);
  }

  async login(emailInput: string, password: string): Promise<SessionResult> {
    const email = normalizeEmail(emailInput);
    const [rows] = await this.database.pool.execute<UserRow[]>(
      'SELECT id, email, password_hash, email_verified_at FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    const user = rows[0];
    const passwordHash = user?.password_hash ?? (await this.dummyPasswordHash);
    const passwordMatches = await verifyPassword(password, passwordHash);
    if (!user?.email_verified_at || !user.password_hash || !passwordMatches) {
      throw new AuthError('invalid_credentials');
    }

    const connection = await this.database.pool.getConnection();
    try {
      await connection.beginTransaction();
      const currentUser = await this.lockUser(connection, user.id);
      if (
        !currentUser?.email_verified_at ||
        !currentUser.password_hash ||
        currentUser.password_hash !== user.password_hash
      ) {
        throw new AuthError('invalid_credentials');
      }
      const sessionToken = await this.insertSession(connection, user.id);
      await connection.commit();
      return { user: { id: user.id, email: user.email }, sessionToken };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  getSession(sessionToken: string): Promise<AuthUser> {
    return this.withSession(sessionToken, (user) => Promise.resolve(user));
  }

  withSession<T>(
    sessionToken: string,
    useSession: (user: AuthUser, connection: PoolConnection) => Promise<T>,
  ): Promise<T> {
    const tokenHash = hashOpaqueToken(sessionToken);
    return this.withActiveSession(tokenHash, async (user, connection) => {
      await connection.execute(
        'UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) WHERE token_hash = ?',
        [tokenHash],
      );
      return useSession({ id: user.id, email: user.email }, connection);
    });
  }

  deleteAccount(
    sessionToken: string,
    expectedOwnerId: string | string[] | undefined,
    password: string,
  ): Promise<void> {
    const tokenHash = hashOpaqueToken(sessionToken);
    return retryLockConflict(() =>
      this.withActiveSession(tokenHash, async (user, connection) => {
        if (user.id !== expectedOwnerId) throw new AuthError('session_changed');
        if (!user.password_hash || !(await verifyPassword(password, user.password_hash))) {
          throw new AuthError('invalid_credentials');
        }

        await connection.execute('DELETE FROM user_vacancies WHERE user_id = ?', [user.id]);
        await connection.execute('DELETE FROM scan_jobs WHERE user_id = ?', [user.id]);
        await connection.execute('DELETE FROM search_profiles WHERE user_id = ?', [user.id]);
        await connection.execute('DELETE FROM users WHERE id = ?', [user.id]);
      }),
    );
  }

  private async withActiveSession<T>(
    tokenHash: Buffer,
    useSession: (user: UserRow, connection: PoolConnection) => Promise<T>,
  ): Promise<T> {
    const connection = await this.database.pool.getConnection();
    try {
      const [sessionRows] = await connection.execute<SessionRow[]>(
        `SELECT user_id FROM user_sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
         LIMIT 1`,
        [tokenHash],
      );
      const session = sessionRows[0];
      if (!session) throw new AuthError('session_expired');

      // Establish the transaction's read view only after locking the account.
      await connection.beginTransaction();
      const user = await this.lockUser(connection, session.user_id);
      if (!user?.email_verified_at) throw new AuthError('session_expired');
      const [activeSessions] = await connection.execute<SessionRow[]>(
        `SELECT user_id FROM user_sessions
         WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL
           AND expires_at > UTC_TIMESTAMP(3)
         LIMIT 1 FOR UPDATE`,
        [tokenHash, session.user_id],
      );
      if (!activeSessions[0]) throw new AuthError('session_expired');

      const result = await useSession(user, connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch((rollbackError: unknown) => {
        connection.destroy();
        throw rollbackError;
      });
      throw error;
    } finally {
      connection.release();
    }
  }

  async logout(sessionToken: string | undefined): Promise<void> {
    if (!sessionToken) return;
    await this.database.pool.execute(
      'UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE token_hash = ? AND revoked_at IS NULL',
      [hashOpaqueToken(sessionToken)],
    );
  }

  async requestPasswordReset(emailInput: string): Promise<{ message: string }> {
    const email = normalizeEmail(emailInput);
    const connection = await this.database.pool.getConnection();
    let delivery: { token: string; userEmail: string } | undefined;
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<UserRow[]>(
        'SELECT id, email, password_hash, email_verified_at FROM users WHERE email = ? FOR UPDATE',
        [email],
      );
      const user = rows[0];
      if (user?.email_verified_at && user.password_hash) {
        const token = await this.insertPasswordResetToken(connection, user.id);
        delivery = { token, userEmail: user.email };
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    if (delivery) {
      await this.email.send({
        to: delivery.userEmail,
        subject: PASSWORD_RESET_SUBJECT,
        text: `Токен сброса пароля: ${delivery.token}`,
        token: delivery.token,
      });
    }
    return { message: 'Если аккаунт существует, на него отправлено письмо.' };
  }

  async resetPassword(token: string, password: string): Promise<{ message: string }> {
    const passwordHash = await hashPassword(password);
    const connection = await this.database.pool.getConnection();
    try {
      await connection.beginTransaction();
      const tokenRow = await this.findPasswordResetToken(connection, token);
      if (!tokenRow) throw new AuthError('invalid_token');
      const user = await this.lockUser(connection, tokenRow.user_id);
      if (!user?.email_verified_at) throw new AuthError('invalid_token');
      const validToken = await this.findPasswordResetToken(connection, token, true);
      if (!validToken || validToken.id !== tokenRow.id) throw new AuthError('invalid_token');

      await connection.execute('UPDATE users SET password_hash = ? WHERE id = ?', [
        passwordHash,
        tokenRow.user_id,
      ]);
      await connection.execute(
        `UPDATE auth_tokens SET consumed_at = UTC_TIMESTAMP(3)
         WHERE user_id = ? AND type = 'password_reset' AND consumed_at IS NULL`,
        [tokenRow.user_id],
      );
      await connection.execute(
        'UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND revoked_at IS NULL',
        [tokenRow.user_id],
      );
      await connection.commit();
      return { message: 'Пароль изменён.' };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async registerWithRetry(
    fullName: string,
    email: string,
    passwordHash: string,
  ): Promise<SessionResult> {
    for (let remaining = REGISTRATION_ATTEMPTS; ; remaining -= 1) {
      const connection = await this.database.pool.getConnection();
      try {
        await connection.beginTransaction();
        const id = await this.insertRegisteredUser(connection, fullName, email, passwordHash);
        const sessionToken = await this.insertSession(connection, id);
        await connection.commit();
        return { user: { id, email }, sessionToken };
      } catch (error) {
        // A lock timeout can leave earlier statements in the transaction active.
        await connection.rollback().catch((rollbackError: unknown) => {
          connection.destroy();
          throw rollbackError;
        });
        if (
          remaining === 1 ||
          !hasDatabaseErrorCode(error, 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT')
        ) {
          throw error;
        }
      } finally {
        connection.release();
      }

      // Stagger retries after returning the connection to the pool.
      await delay(10 + Math.random() * 20);
    }
  }

  private async insertRegisteredUser(
    connection: PoolConnection,
    fullName: string,
    email: string,
    passwordHash: string,
  ): Promise<string> {
    try {
      // The base API uses email_verified_at to protect active accounts during registration.
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO users (full_name, email, password_hash, email_verified_at)
         VALUES (?, ?, ?, UTC_TIMESTAMP(3))`,
        [fullName, email, passwordHash],
      );
      return String(result.insertId);
    } catch (error) {
      if (hasDatabaseErrorCode(error, 'ER_DUP_ENTRY')) throw new AuthError('email_unavailable');
      throw error;
    }
  }

  private async insertSession(connection: PoolConnection, userId: string): Promise<string> {
    const token = createOpaqueToken();
    await connection.execute(
      'INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
      [userId, hashOpaqueToken(token), new Date(Date.now() + SESSION_LIFETIME_MS)],
    );
    return token;
  }

  private async insertPasswordResetToken(
    connection: PoolConnection,
    userId: string,
  ): Promise<string> {
    const token = createOpaqueToken();
    await connection.execute(
      `INSERT INTO auth_tokens (user_id, type, token_hash, expires_at)
       VALUES (?, 'password_reset', ?, ?)`,
      [userId, hashOpaqueToken(token), new Date(Date.now() + RESET_LIFETIME_MS)],
    );
    return token;
  }

  private async findPasswordResetToken(
    connection: PoolConnection,
    token: string,
    forUpdate = false,
  ): Promise<AuthTokenRow | undefined> {
    const lock = forUpdate ? ' FOR UPDATE' : '';
    const [rows] = await connection.execute<AuthTokenRow[]>(
      `SELECT id, user_id, consumed_at FROM auth_tokens
       WHERE token_hash = ? AND type = 'password_reset' AND consumed_at IS NULL
         AND expires_at > UTC_TIMESTAMP(3)
       LIMIT 1${lock}`,
      [hashOpaqueToken(token)],
    );
    return rows[0];
  }

  private async lockUser(connection: PoolConnection, userId: string): Promise<UserRow | undefined> {
    const [rows] = await connection.execute<UserRow[]>(
      'SELECT id, email, password_hash, email_verified_at FROM users WHERE id = ? FOR UPDATE',
      [userId],
    );
    return rows[0];
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
