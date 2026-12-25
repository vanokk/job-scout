import { Injectable } from '@nestjs/common';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { DatabaseService } from '../database/database.service';
import { AuthError } from './auth.errors';
import { createOpaqueToken, hashOpaqueToken, hashPassword, verifyPassword } from './auth-crypto';
import { LocalEmailAdapter, LOCAL_EMAIL_SUBJECTS } from './local-email.adapter';

const VERIFICATION_LIFETIME_MS = 24 * 60 * 60 * 1000;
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
export type LoginResult = { user: AuthUser; sessionToken: string };

@Injectable()
export class AuthService {
  private readonly dummyPasswordHash = hashPassword(randomBytes(24).toString('hex'));

  constructor(
    private readonly database: DatabaseService,
    private readonly email: LocalEmailAdapter,
  ) {}

  async register(emailInput: string, password: string): Promise<{ message: string }> {
    const email = normalizeEmail(emailInput);
    const passwordHash = await hashPassword(password);
    const token = await this.registerWithRetry(email, passwordHash);

    if (token) {
      await this.email.send({
        to: email,
        subject: LOCAL_EMAIL_SUBJECTS.verification,
        text: `Токен подтверждения: ${token}`,
        token,
      });
    }
    return { message: 'Если адрес можно зарегистрировать, на него отправлено письмо.' };
  }

  async verifyEmail(token: string, password: string): Promise<{ message: string }> {
    const connection = await this.database.pool.getConnection();
    try {
      await connection.beginTransaction();
      const tokenRow = await this.findToken(connection, token, 'email_verification');
      if (!tokenRow) throw new AuthError('invalid_token');
      const user = await this.lockUser(connection, tokenRow.user_id);
      const validToken = await this.findToken(connection, token, 'email_verification', true);
      if (!validToken || validToken.id !== tokenRow.id) throw new AuthError('invalid_token');
      if (!user?.password_hash || !(await verifyPassword(password, user.password_hash))) {
        throw new AuthError('invalid_token');
      }

      await connection.execute(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP(3)) WHERE id = ?',
        [tokenRow.user_id],
      );
      await connection.execute(
        'UPDATE auth_tokens SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ?',
        [tokenRow.id],
      );
      await connection.commit();
      return { message: 'Email подтверждён.' };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async login(emailInput: string, password: string): Promise<LoginResult> {
    const email = normalizeEmail(emailInput);
    const [rows] = await this.database.pool.execute<UserRow[]>(
      'SELECT id, email, password_hash, email_verified_at FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    const user = rows[0];
    const passwordHash = user?.password_hash ?? (await this.dummyPasswordHash);
    const passwordMatches = await verifyPassword(password, passwordHash);
    if (!user || !user.email_verified_at || !user.password_hash || !passwordMatches) {
      throw new AuthError('invalid_credentials');
    }

    const connection = await this.database.pool.getConnection();
    try {
      await connection.beginTransaction();
      const currentUser = await this.lockUser(connection, user.id);
      if (
        !currentUser ||
        !currentUser.email_verified_at ||
        !currentUser.password_hash ||
        currentUser.password_hash !== user.password_hash
      ) {
        throw new AuthError('invalid_credentials');
      }
      const sessionToken = createOpaqueToken();
      await connection.execute(
        'INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
        [user.id, hashOpaqueToken(sessionToken), new Date(Date.now() + SESSION_LIFETIME_MS)],
      );
      await connection.commit();
      return { user: { id: user.id, email: user.email }, sessionToken };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async getSession(sessionToken: string): Promise<AuthUser> {
    const tokenHash = hashOpaqueToken(sessionToken);
    const connection = await this.database.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [sessionRows] = await connection.execute<SessionRow[]>(
        `SELECT user_id FROM user_sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
         LIMIT 1`,
        [tokenHash],
      );
      const session = sessionRows[0];
      if (!session) throw new AuthError('session_expired');

      const user = await this.lockUser(connection, session.user_id);
      if (!user) throw new AuthError('session_expired');
      const [activeSessions] = await connection.execute<SessionRow[]>(
        `SELECT user_id FROM user_sessions
         WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL
           AND expires_at > UTC_TIMESTAMP(3)
         LIMIT 1 FOR UPDATE`,
        [tokenHash, session.user_id],
      );
      if (!activeSessions[0]) throw new AuthError('session_expired');

      await connection.execute(
        'UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) WHERE token_hash = ?',
        [tokenHash],
      );
      await connection.commit();
      return { id: user.id, email: user.email };
    } catch (error) {
      await connection.rollback();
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
      if (user?.password_hash && user.email_verified_at) {
        const token = await this.insertAuthToken(
          connection,
          user.id,
          'password_reset',
          RESET_LIFETIME_MS,
        );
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
        subject: LOCAL_EMAIL_SUBJECTS.reset,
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
      const tokenRow = await this.findToken(connection, token, 'password_reset');
      if (!tokenRow) throw new AuthError('invalid_token');
      await this.lockUser(connection, tokenRow.user_id);
      const validToken = await this.findToken(connection, token, 'password_reset', true);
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
    email: string,
    passwordHash: string,
  ): Promise<string | undefined> {
    for (let remaining = REGISTRATION_ATTEMPTS; ; remaining -= 1) {
      const connection = await this.database.pool.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.execute<UserRow[]>(
          'SELECT id, email, password_hash, email_verified_at FROM users WHERE email = ? FOR UPDATE',
          [email],
        );
        const user = rows[0];
        if (user?.email_verified_at) {
          await connection.commit();
          return;
        }

        let userId = user?.id;
        if (userId) {
          await connection.execute('UPDATE users SET password_hash = ? WHERE id = ?', [
            passwordHash,
            userId,
          ]);
        } else {
          const [result] = await connection.execute<ResultSetHeader>(
            'INSERT INTO users (email, password_hash) VALUES (?, ?)',
            [email, passwordHash],
          );
          userId = String(result.insertId);
        }

        const token = await this.insertAuthToken(
          connection,
          userId,
          'email_verification',
          VERIFICATION_LIFETIME_MS,
        );
        await connection.commit();
        return token;
      } catch (error) {
        // A lock timeout can leave earlier statements in the transaction active.
        await connection.rollback().catch((rollbackError: unknown) => {
          connection.destroy();
          throw rollbackError;
        });
        if (hasDatabaseErrorCode(error, 'ER_DUP_ENTRY')) return;
        if (
          remaining === 1 ||
          !hasDatabaseErrorCode(error, 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT')
        ) {
          throw error;
        }
      } finally {
        connection.release();
      }

      // Missing emails can share an index gap. Stagger retries after returning the connection.
      await delay(10 + Math.random() * 20);
    }
  }

  private async insertAuthToken(
    connection: PoolConnection,
    userId: string,
    type: 'email_verification' | 'password_reset',
    lifetimeMs: number,
  ): Promise<string> {
    const token = createOpaqueToken();
    if (type === 'email_verification') {
      await connection.execute(
        `UPDATE auth_tokens SET consumed_at = UTC_TIMESTAMP(3)
         WHERE user_id = ? AND type = ? AND consumed_at IS NULL`,
        [userId, type],
      );
    }
    await connection.execute(
      'INSERT INTO auth_tokens (user_id, type, token_hash, expires_at) VALUES (?, ?, ?, ?)',
      [userId, type, hashOpaqueToken(token), new Date(Date.now() + lifetimeMs)],
    );
    return token;
  }

  private async findToken(
    connection: PoolConnection,
    token: string,
    type: 'email_verification' | 'password_reset',
    forUpdate = false,
  ): Promise<AuthTokenRow | undefined> {
    const lock = forUpdate ? ' FOR UPDATE' : '';
    const [rows] = await connection.execute<AuthTokenRow[]>(
      `SELECT id, user_id, consumed_at FROM auth_tokens
       WHERE token_hash = ? AND type = ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
       LIMIT 1${lock}`,
      [hashOpaqueToken(token), type],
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

function hasDatabaseErrorCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  );
}
